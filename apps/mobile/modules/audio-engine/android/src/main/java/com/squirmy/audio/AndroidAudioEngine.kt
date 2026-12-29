package com.squirmy.audio

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.SilenceMediaSource
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

internal data class StatusSnapshot(
  val entryId: String? = null,
  val state: String = "idle",
  val positionMs: Long = 0L,
  val anchorElapsedMs: Long = 0L,
  val rate: Double = 1.0,
  val durationMs: Long = C.TIME_UNSET,
  val bufferedMs: Long = 0L,
  val playing: Boolean = false,
  val error: String? = null,
  val generation: Long = 0L,
) {
  fun currentPositionMs(nowElapsedMs: Long = SystemClock.elapsedRealtime()): Long {
    if (entryId == null) return 0L
    if (state != "playing" || anchorElapsedMs <= 0L) return positionMs.coerceAtLeast(0L)
    val elapsed = (nowElapsedMs - anchorElapsedMs).coerceAtLeast(0L)
    val extrapolated = positionMs + (elapsed * rate).toLong()
    val bounded = if (durationMs > 0L) extrapolated.coerceAtMost(durationMs) else extrapolated
    return bounded.coerceAtLeast(0L)
  }

  fun toMap(nowElapsedMs: Long = SystemClock.elapsedRealtime()): Map<String, Any?> = mapOf(
    "entryId" to entryId,
    "state" to state,
    "positionMs" to currentPositionMs(nowElapsedMs),
    "playing" to playing,
  )
}

internal data class PendingResume(
  val requestId: String,
  val account: String?,
  val entryId: String,
)

@UnstableApi
internal class AndroidAudioEngine private constructor(private val context: Context) {
  companion object {
    @Volatile private var instance: AndroidAudioEngine? = null
    fun existing(): AndroidAudioEngine? = instance
    fun get(context: Context): AndroidAudioEngine =
      instance ?: synchronized(this) {
        instance ?: AndroidAudioEngine(context.applicationContext).also { instance = it }
      }
  }

  val listeners = CopyOnWriteArraySet<AudioEventSink>()
  private val main = Handler(Looper.getMainLooper())
  private val cache = PlaybackCache(context, ::emit)
  private val attributes = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
  private val gains = ConcurrentHashMap<String, TrackGain>()
  private val snapshotLock = Any()
  private var commandGen = 0L
  private var appliedGen = 0L
  @Volatile private var snapshot = StatusSnapshot()
  private var tag = 0L
  private var curve: EqualizerCurve? = null
  private var fadeSeconds = 0.0
  private var playbackRate = 1.0
  private var smart = false
  private var sleepLevel = 1f
  private var held = false
  private var heldEntryId: String? = null
  var heldMetadata: MediaMetadata? = null
    private set
  private var current: PlaybackSource? = null
  private var next: PlaybackSource? = null
  private var wasReady = false
  private var focusInterrupted = false
  private var tickScheduled = false
  private var lastStatus: Map<String, Any?>? = null
  // Created lazily on first playback, preload, or audio-session hold so cold launch stays off ExoPlayer init.
  private var deck: Deck? = null
  internal val existingPlayer: ExoPlayer? get() = deck?.player
  private var standby: Deck? = null
  private var fade: Fade? = null
  private var missedFade = false
  private val recovery = DecoderRecovery()
  private var recoveringEntryId: String? = null
  private var previousRemoved = false
  private var deliveredEnd = false
  private var serviceRequested = false
  @Volatile var service: SquirmyMediaService? = null
    set(value) {
      field = value
      if (value == null) serviceRequested = false
    }

  val recent = RecentSession(context)
  private var resumeRequestSeq = 0L
  @Volatile internal var pendingResume: PendingResume? = null
    private set
  @Volatile var activityResume: Map<String, String>? = null
  val resuming: Boolean get() = pendingResume != null
  var sessionAttached = false
    private set

  internal fun beginPendingResume(account: String?, entryId: String): String {
    val id = (++resumeRequestSeq).toString()
    pendingResume = PendingResume(id, account, entryId)
    return id
  }

  internal fun clearPendingResume(requestId: String? = null): Boolean {
    val currentPending = pendingResume ?: return false
    if (requestId != null && currentPending.requestId != requestId) return false
    pendingResume = null
    service?.updateResumeTimeout()
    service?.refreshPlayer()
    return true
  }

  fun hasPendingActivityResume(): Boolean =
    activityResume != null || service?.hasResumeRoot == true

  internal fun activeHeldEntryId(): String? = if (held && current == null) heldEntryId else null

  internal fun hasActivePlayRequest(): Boolean {
    val holdingSilence = held && current == null
    if (resuming && !holdingSilence) return true
    val player = existingPlayer ?: return false
    if (!player.playWhenReady || focusInterrupted ||
      player.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE) {
      return false
    }
    return player.playbackState == Player.STATE_READY ||
      player.playbackState == Player.STATE_BUFFERING ||
      (recoveringEntryId != null && current != null)
  }

  fun currentStatus(): Map<String, Any?> = snapshot.toMap()

  private fun nextOptimistic(transform: (StatusSnapshot, Long) -> StatusSnapshot): Long =
    synchronized(snapshotLock) {
      val gen = ++commandGen
      snapshot = transform(snapshot, gen)
      gen
    }

  private fun publishSnapshot(next: StatusSnapshot) {
    synchronized(snapshotLock) {
      if (next.generation >= snapshot.generation) {
        snapshot = next
      }
    }
  }

  private fun ensureDeck(): Deck =
    deck ?: Deck(true).also {
      deck = it
      service?.refreshPlayer()
    }

  private fun buildLoadControl(): DefaultLoadControl =
    DefaultLoadControl.Builder()
      .setBufferDurationsMs(15_000, 50_000, 500, 1_500)
      .build()

  fun enqueueLoad(item: AudioItem) {
    val startMs = item.startMs.toLong().coerceAtLeast(0L)
    val now = SystemClock.elapsedRealtime()
    val gen = nextOptimistic { prev, generation ->
      StatusSnapshot(
        entryId = item.entryId,
        state = "loading",
        positionMs = startMs,
        anchorElapsedMs = now,
        rate = prev.rate,
        playing = item.autoplay,
        generation = generation,
      )
    }
    main.post {
      appliedGen = gen
      load(item)
    }
  }

  fun enqueuePlay() {
    val now = SystemClock.elapsedRealtime()
    val gen = nextOptimistic { prev, generation ->
      if (prev.entryId == null) prev.copy(generation = generation)
      else prev.copy(
        positionMs = if (prev.state == "ended") 0L else prev.currentPositionMs(now),
        anchorElapsedMs = now,
        playing = true,
        generation = generation,
      )
    }
    main.post {
      appliedGen = gen
      play()
    }
  }

  fun enqueuePause() {
    val now = SystemClock.elapsedRealtime()
    val gen = nextOptimistic { prev, generation ->
      if (prev.entryId == null) prev.copy(generation = generation)
      else prev.copy(
        state = if (prev.state == "playing" || prev.state == "buffering") "paused" else prev.state,
        positionMs = prev.currentPositionMs(now),
        anchorElapsedMs = now,
        playing = false,
        generation = generation,
      )
    }
    main.post {
      appliedGen = gen
      pause()
    }
  }

  fun enqueueSeek(positionMs: Long) {
    val now = SystemClock.elapsedRealtime()
    val gen = nextOptimistic { prev, generation ->
      if (prev.entryId == null) prev.copy(generation = generation)
      else {
        val clamped = positionMs.coerceAtLeast(0L)
          .let { if (prev.durationMs > 0L) it.coerceAtMost(prev.durationMs) else it }
        prev.copy(
          positionMs = clamped,
          anchorElapsedMs = now,
          generation = generation,
        )
      }
    }
    main.post {
      appliedGen = gen
      seek(positionMs)
    }
  }

  fun enqueueSetRate(rate: Double) {
    if (rate !in 0.5..2.0) return
    val now = SystemClock.elapsedRealtime()
    val gen = nextOptimistic { prev, generation ->
      prev.copy(
        positionMs = prev.currentPositionMs(now),
        anchorElapsedMs = now,
        rate = rate,
        generation = generation,
      )
    }
    main.post {
      appliedGen = gen
      setRate(rate)
    }
  }

  fun enqueueStop() {
    val gen = nextOptimistic { prev, generation ->
      StatusSnapshot(
        entryId = null,
        state = "idle",
        positionMs = 0L,
        anchorElapsedMs = 0L,
        rate = prev.rate,
        playing = false,
        generation = generation,
      )
    }
    main.post {
      appliedGen = gen
      stop()
    }
  }

  fun attachSession(account: String) {
    recent.select(account)
    sessionAttached = true
    ensureService()
    service?.refreshPlayer()
  }

  fun detachSession() {
    sessionAttached = false
    service?.refreshPlayer()
  }

  fun forgetSession() {
    activityResume = null
    clearPendingResume()
    recent.select(null)
    detachSession()
    service?.stopSelf()
  }

  var favorite: Favorite? = null
    private set

  data class Favorite(val entryId: String, val active: Boolean, val label: String)
  private data class Fade(val start: Long, val duration: Long)

  private inner class Deck(focus: Boolean) {
    val dsp = PlaybackDsp().apply { this.curve = this@AndroidAudioEngine.curve }
    val player = ExoPlayer.Builder(context, PlaybackRenderers(context, dsp, gains).setEnableDecoderFallback(true))
      .setLoadControl(buildLoadControl())
      .setTrackSelector(DefaultTrackSelector(context).apply {
        parameters = buildUponParameters().setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true).build()
      })
      .setAudioAttributes(attributes, focus)
      .setHandleAudioBecomingNoisy(focus)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .build()

    init {
      player.playbackParameters = PlaybackParameters(playbackRate.toFloat())
      if (focus) player.volume = sleepLevel
      player.addListener(object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
          if (this@Deck !== deck) return
          if (player.playbackState == Player.STATE_READY && current != null) wasReady = true
          if (player.playbackState == Player.STATE_ENDED) endCurrent()
          updateStatus()
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
          if (this@Deck !== deck || reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) return
          val promoted = next ?: return
          if (mediaItem?.mediaId == promoted.item.entryId) {
            val prepared = standby
            // Promote audible standby only when primary is still actively playing/buffering (not paused
            // or suppressed); otherwise keep primary so queued noisy/focus-loss callbacks in this flush run.
            if (fade != null && prepared != null &&
              player.playWhenReady && !focusInterrupted &&
              player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
              prepared.player.playbackState == Player.STATE_READY &&
              prepared.player.playerError == null) {
              finishOverlap(prepared, promoted)
            } else {
              cancelOverlap()
              promote(promoted)
            }
          }
        }

        override fun onPlayerError(error: PlaybackException) {
          if (this@Deck !== deck) {
            main.post {
              if (standby === this@Deck) {
                missedFade = true
                cancelOverlap()
              }
            }
            return
          }
          val entry = current ?: return
          if (recovery.shouldRetry(entry.item.entryId, error.errorCode, SystemClock.elapsedRealtime())) {
            // The decoder is made again and the song goes on from where it stopped, playing if it was.
            recoveringEntryId = entry.item.entryId
            emit("log", mapOf("message" to "Playback failed (${error.errorCodeName}); trying again at ${player.currentPosition} ms"))
            main.post {
              val pending = recoveringEntryId == entry.item.entryId
              if (pending) recoveringEntryId = null
              if (current === entry && player.playerError != null) {
                player.prepare()
              } else if (pending) {
                updateStatus()
              }
            }
            return
          }
          recoveringEntryId = null
          emit("error", mapOf("entryId" to entry.item.entryId, "message" to error.errorCodeName))
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
          if (this@Deck !== deck || playWhenReady) return
          if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY ||
            reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS) {
            val entryId = current?.item?.entryId
              ?: (if (held) heldEntryId ?: pendingResume?.entryId else null)
              ?: shownEntryId()
            if (held) clearPendingResume()
            cancelOverlap()
            entryId?.let { emit("interrupted", mapOf("entryId" to it)) }
          }
        }

        override fun onPlaybackSuppressionReasonChanged(reason: Int) {
          if (this@Deck !== deck) return
          val entryId = current?.item?.entryId
            ?: if (held) heldEntryId ?: pendingResume?.entryId ?: shownEntryId() else null
          if (reason == Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS) {
            if (current == null && !held) return
            // ExoPlayer keeps playWhenReady set and regains focus itself. JS's mirrored
            // pause must leave this request in place so Android can signal the resume.
            focusInterrupted = true
            cancelOverlap()
            entryId?.let { emit("interrupted", mapOf("entryId" to it)) }
          } else if (focusInterrupted) {
            focusInterrupted = false
            if (entryId != null && player.playWhenReady && reason == Player.PLAYBACK_SUPPRESSION_REASON_NONE) {
              emit("resumed", mapOf("entryId" to entryId))
            }
          }
        }
      })
    }
  }

  fun load(item: AudioItem) {
    if (item.autoplay || held) pendingResume = null
    cancelOverlap()
    val player = ensureDeck().player
    player.stop()
    gains.clear()
    current = source(item)
    next = null
    heldEntryId = null
    heldMetadata = null
    previousRemoved = false
    missedFade = false
    recoveringEntryId = null
    wasReady = false
    deliveredEnd = false
    focusInterrupted = false
    favorite = null
    service?.refreshFavorite()
    updateCache()
    ensureService()
    player.repeatMode = Player.REPEAT_MODE_OFF
    player.setMediaSource(requireNotNull(current).create(), item.startMs.toLong().coerceAtLeast(0))
    player.playWhenReady = item.autoplay
    player.volume = sleepLevel
    player.prepare()
    service?.refreshLibrary()
    updateStatus()
  }

  fun preload(item: AudioItem?) {
    if (current == null || item?.entryId == current?.item?.entryId) return
    val player = ensureDeck().player
    cancelOverlap()
    missedFade = false
    removePrevious()
    if (player.mediaItemCount > 1) player.removeMediaItems(1, player.mediaItemCount)
    next = item?.let(::source)
    updateCache()
    next?.let { player.addMediaSource(it.create()) }
    service?.refreshLibrary()
  }

  fun play() {
    if (current == null && !held) {
      clearPendingResume()
      return
    }
    pendingResume = null
    ensureService()
    val player = ensureDeck().player
    if (player.playbackState == Player.STATE_IDLE) {
      recoveringEntryId = null
      player.prepare()
    }
    if (player.playbackState == Player.STATE_ENDED) seek(0)
    player.play()
    updateStatus()
  }

  fun pause() {
    val wasTryingToPlay = deck?.player?.playWhenReady == true
    if (!focusInterrupted) deck?.player?.pause()
    standby?.player?.pause()
    if (!focusInterrupted && (held || wasTryingToPlay)) clearPendingResume()
    updateStatus()
  }

  fun seek(positionMs: Long) {
    if (current == null) return
    val player = deck?.player ?: return
    cancelOverlap()
    missedFade = false
    val bound = player.duration.takeIf { it >= 0 } ?: Long.MAX_VALUE
    if (positionMs < bound && player.playbackState == Player.STATE_ENDED) deliveredEnd = false
    player.seekTo(positionMs.coerceIn(0, bound))
    updateStatus(force = true)
  }

  fun setRate(rate: Double) {
    if (rate !in 0.5..2.0 || rate == playbackRate) return
    playbackRate = rate
    val parameters = PlaybackParameters(rate.toFloat())
    deck?.player?.playbackParameters = parameters
    standby?.player?.playbackParameters = parameters
    updateStatus()
  }

  fun setGain(gain: Double) {
    if (gain.isFinite()) current?.gain?.level = gain.coerceIn(0.0, 32.0)
  }

  fun setEqualizer(curve: EqualizerCurve?) {
    val validTypes = setOf("peaking", "lowshelf", "highshelf")
    this.curve = curve?.let {
      EqualizerCurve(
        bandsDb = it.bandsDb.take(10).map { db -> if (db.isFinite()) db else 0.0 },
        preampDb = if (it.preampDb.isFinite()) it.preampDb.coerceIn(-24.0, 12.0) else 0.0,
        filters = it.filters.asSequence()
          .filter { f ->
            f.type in validTypes &&
              f.frequencyHz.isFinite() && f.gainDb.isFinite() && f.q.isFinite() &&
              f.frequencyHz > 0.0 && f.q > 0.0
          }
          .take(20)
          .map { f ->
            ParametricFilter(
              type = f.type,
              frequencyHz = f.frequencyHz.coerceIn(10.0, 24_000.0),
              gainDb = f.gainDb.coerceIn(-24.0, 24.0),
              q = f.q.coerceIn(0.1, 20.0),
            )
          }
          .toList(),
      )
    }
    deck?.dsp?.curve = this.curve
    standby?.dsp?.curve = this.curve
  }

  fun setCrossfade(seconds: Double) {
    fadeSeconds = if (seconds.isFinite()) seconds.coerceIn(0.0, 12.0) else 0.0
    if (fade == null) cancelOverlap()
  }

  fun setSmartTransitions(smart: Boolean) {
    this.smart = smart
    if (fade == null) cancelOverlap()
  }

  fun setFade(level: Double) {
    sleepLevel = if (level.isFinite()) level.coerceIn(0.0, 1.0).toFloat() else 1f
    val overlap = fade
    if (overlap == null) deck?.player?.volume = sleepLevel
    else setMix(fadeProgress(overlap))
  }

  fun stop() {
    cancelOverlap()
    current = null
    next = null
    recoveringEntryId = null
    gains.clear()
    focusInterrupted = false
    deck?.player?.let {
      it.stop()
      it.clearMediaItems()
    }
    updateCache()
    if (held) startSilence()
    service?.refreshLibrary()
    updateStatus()
  }

  fun hold(hold: Boolean) {
    if (held == hold) return
    held = hold
    if (current != null) {
      if (!hold) clearPendingResume()
      return
    }
    if (hold) startSilence()
    else {
      focusInterrupted = false
      heldEntryId = null
      heldMetadata = null
      deck?.player?.let {
        it.stop()
        it.clearMediaItems()
      }
      clearPendingResume()
      service?.refreshLibrary()
    }
  }

  private fun startSilence() {
    ensureService()
    val player = ensureDeck().player
    player.repeatMode = Player.REPEAT_MODE_ONE
    player.setMediaSource(SilenceMediaSource.Factory().setDurationUs(30_000_000).createMediaSource())
    player.prepare()
    player.play()
  }

  private fun buildSnapshot(): StatusSnapshot {
    val player = deck?.player
    val id = current?.item?.entryId
    val recovering = id != null && recoveringEntryId == id
    val state = when {
      id == null || player == null -> "idle"
      recovering -> if (wasReady) "buffering" else "loading"
      player.playerError != null -> "error"
      player.playbackState == Player.STATE_ENDED -> "ended"
      player.playbackState == Player.STATE_IDLE -> "loading"
      player.playbackState == Player.STATE_BUFFERING -> if (wasReady) "buffering" else "loading"
      player.isPlaying -> "playing"
      else -> "paused"
    }
    val now = SystemClock.elapsedRealtime()
    val positionMs = if (id == null || player == null) 0L else player.currentPosition.coerceAtLeast(0L)
    val durationMs = player?.duration?.takeIf { it > 0L } ?: C.TIME_UNSET
    val bufferedMs = if (id == null || player == null) 0L else player.bufferedPosition.coerceAtLeast(0L)
    val error = if (id != null && !recovering) player?.playerError?.errorCodeName else null
    return StatusSnapshot(
      entryId = id,
      state = state,
      positionMs = positionMs,
      anchorElapsedMs = now,
      rate = playbackRate,
      durationMs = durationMs,
      bufferedMs = bufferedMs,
      playing = id != null && player != null && player.playWhenReady && !focusInterrupted,
      error = error,
      generation = appliedGen,
    )
  }

  fun status(): Map<String, Any?> = buildSnapshot().toMap()

  fun setMetadata(entryId: String, item: NowPlayingItem) {
    val playing = current
    if (playing?.item?.entryId != entryId && (playing != null || !held)) return
    val builder = MediaMetadata.Builder().setTitle(item.title).setArtist(item.artist).setAlbumTitle(item.album)
      .setDurationMs(item.durationMs.toLong().takeIf { it > 0 })
      .setIsBrowsable(false).setIsPlayable(true)
    attachArtwork(builder, item.artworkUrl?.let(Uri::parse))
    val metadata = builder.build()
    if (playing != null) {
      playing.mediaItem = playing.mediaItem.buildUpon().setMediaMetadata(metadata).build()
      deck?.player?.let { it.replaceMediaItem(it.currentMediaItemIndex, playing.mediaItem) }
    } else {
      heldEntryId = entryId
      heldMetadata = metadata
      service?.refreshPlayer()
    }
    service?.refreshLibrary()
  }

  fun setFavorite(entryId: String, available: Boolean, active: Boolean, label: String) {
    if (entryId != shownEntryId()) return
    favorite = if (available) Favorite(entryId, active, label) else null
    service?.refreshFavorite()
  }

  fun clearMetadata() {
    favorite = null
    heldEntryId = null
    heldMetadata = null
    service?.refreshPlayer()
    service?.refreshFavorite()
    service?.refreshLibrary()
  }

  fun shownEntryId(): String? = current?.item?.entryId ?: heldEntryId ?: recent.entryId.takeIf { sessionAttached || resuming }

  fun browseItems(): List<MediaItem> {
    val playing = current ?: return emptyList()
    // Browser results contain IDs and metadata only. Signed playback URLs stay in the engine.
    val result = mutableListOf(MediaItem.Builder().setMediaId(playing.item.entryId)
      .setMediaMetadata(playing.mediaItem.mediaMetadata.buildUpon()
        .setTitle(playing.mediaItem.mediaMetadata.title ?: "Now Playing")
        .setIsBrowsable(false).setIsPlayable(true).build()).build())
    next?.let {
      result.add(MediaItem.Builder().setMediaId(it.item.entryId)
        .setMediaMetadata(MediaMetadata.Builder().setTitle("Next in queue")
          .setIsBrowsable(false).setIsPlayable(true).build()).build())
    }
    return result
  }

  fun remote(command: String, positionMs: Long? = null) {
    if (shownEntryId() == null) return
    val payload = mutableMapOf<String, Any?>("command" to command)
    if (positionMs != null) payload["positionMs"] = positionMs
    emit("onRemoteCommand", payload)
  }

  fun prefetch(key: String, url: String) = cache.prefetch(key, url)
  fun cancelPrefetch(key: String) = cache.cancel(key)
  fun clearCache(prefix: String? = null) = cache.clear(prefix)

  private fun source(item: AudioItem): PlaybackSource {
    val id = (++tag).toString()
    return PlaybackSource(item, id, cache).also { gains[id] = it.gain }
  }

  private fun updateCache() {
    val sources = listOfNotNull(current, next)
    gains.entries.removeAll { gain -> sources.none { it.gain === gain.value } }
    cache.setActive(sources.map { it.item })
  }

  private fun ensureService() {
    if (serviceRequested || service != null) return
    try {
      context.startService(Intent(context, SquirmyMediaService::class.java))
      serviceRequested = true
    } catch (error: IllegalStateException) {
      emit("log", mapOf("message" to "Android could not start the media service: ${error.javaClass.simpleName}"))
    }
  }

  private fun emit(event: String, payload: Map<String, Any?>) {
    for (listener in listeners) listener(event, payload)
  }

  private fun endCurrent() {
    val entry = current ?: return
    if (deliveredEnd) return
    deliveredEnd = true
    emit("ended", mapOf("entryId" to entry.item.entryId))
  }

  private fun promote(promoted: PlaybackSource) {
    val player = deck?.player ?: return
    val ended = current
    current = promoted
    next = null
    recoveringEntryId = null
    wasReady = player.playbackState == Player.STATE_READY
    deliveredEnd = false
    missedFade = false
    favorite = null
    previousRemoved = player.currentMediaItemIndex == 0
    updateCache()
    service?.refreshFavorite()
    service?.refreshLibrary()
    ended?.let { emit("ended", mapOf("entryId" to it.item.entryId)) }
    updateStatus()
    // Do not mutate ExoPlayer's playlist from inside its transition callback.
    main.post { if (current === promoted) removePrevious() }
  }

  private fun removePrevious() {
    val player = deck?.player ?: return
    if (!previousRemoved && player.currentMediaItemIndex > 0) {
      player.removeMediaItems(0, player.currentMediaItemIndex)
      previousRemoved = true
    }
  }

  private fun updateStatus(force: Boolean = false) {
    service?.updateResumeTimeout()
    val snap = buildSnapshot()
    publishSnapshot(snap)
    val state = snap.toMap(snap.anchorElapsedMs)
    val player = deck?.player
    if (player != null) {
      current?.item?.entryId?.takeIf { player.currentMediaItem?.mediaId == it }?.let {
        recent.position(it, player.currentPosition)
      }
    }
    if (force || state["entryId"] != lastStatus?.get("entryId") || state["state"] != lastStatus?.get("state") ||
      state["playing"] != lastStatus?.get("playing")) {
      emit("status", state)
    }
    lastStatus = state
    scheduleTick()
  }

  private fun scheduleTick() {
    val player = deck?.player ?: return
    if (!tickScheduled && current != null && player.playWhenReady &&
      player.playbackState != Player.STATE_ENDED && player.playerError == null) {
      tickScheduled = true
      main.postDelayed(tick, if (standby != null) 20L else 200L)
    }
  }

  private val tick = Runnable {
    tickScheduled = false
    val player = deck?.player
    if (player != null && current != null && player.playWhenReady &&
      player.playbackState != Player.STATE_ENDED && player.playerError == null) {
      advanceOverlap()
      val id = current?.item?.entryId
      if (id != null && player.currentMediaItem?.mediaId == id &&
        kotlin.math.abs(player.currentPosition - recent.positionMs) >= 5000) recent.position(id, player.currentPosition)
      publishSnapshot(buildSnapshot())
    }
    scheduleTick()
  }

  private data class Plan(val start: Long, val end: Long, val incomingStart: Long)

  private fun transitionPlan(outgoing: PlaybackSource, incoming: PlaybackSource): Plan? {
    val length = deck?.player?.duration?.takeIf { it > 0 }
      ?: outgoing.mediaItem.mediaMetadata.durationMs ?: return null
    val timing = outgoing.item.timing
    val upcoming = incoming.item.timing
    val incomingLength = incoming.item.gapless?.takeIf { it.sampleRate > 0 }
      ?.let { it.frames * 1000.0 / it.sampleRate }
      ?: standby?.player?.duration?.takeIf { it > 0 }?.toDouble()
    val inLength = incomingLength ?: Double.POSITIVE_INFINITY
    val outgoingHalf = length / 2.0
    val incomingHalf = inLength / 2
    fun within(value: Double?, low: Double, high: Double): Double? =
      value?.takeIf { it.isFinite() && it >= low && it <= high }
    val end = within(timing?.audibleEndMs, outgoingHalf, length.toDouble()) ?: length.toDouble()
    val start = within(upcoming?.audibleStartMs, 0.0, incomingHalf) ?: 0.0
    var span = minOf(fadeSeconds * 1000 * playbackRate, outgoingHalf, incomingHalf)
    if (smart) {
      val outro = within(timing?.outroStartMs, outgoingHalf, end)?.let { end - it }
      val intro = within(upcoming?.introEndMs, start, incomingHalf)?.let { it - start }
      if (outro != null || intro != null) span = minOf(span, maxOf(1000.0, outro ?: 0.0, intro ?: 0.0))
      val outBpm = within(timing?.bpm, 0.0, Double.MAX_VALUE) ?: 0.0
      val inBpm = within(upcoming?.bpm, 0.0, Double.MAX_VALUE) ?: 0.0
      val inEnd = within(upcoming?.audibleEndMs, incomingHalf, inLength) ?: inLength
      val outBeat = within(timing?.beatOffsetMs, 0.0, end)
      val inBeat = within(upcoming?.beatOffsetMs, 0.0, inEnd)
      if (span > 0 && outBpm > 0 && inBpm > 0 && outBeat != null && inBeat != null) {
        val ratio = inBpm / outBpm
        val normalized = ratio / Math.pow(2.0, kotlin.math.floor(kotlin.math.log2(ratio) + 0.5))
        if (kotlin.math.abs(normalized - 1) <= 0.06 + Math.ulp(1.0)) {
          val outPeriod = 60_000 / outBpm
          val inPeriod = 60_000 / inBpm
          val outStart = within(timing?.audibleStartMs, 0.0, outgoingHalf) ?: 0.0
          val maxFade = minOf(outgoingHalf, incomingHalf, end - outStart, inEnd - start)
          span = minOf(span, maxFade)
          val incomingBeat = inBeat + maxOf(0.0, kotlin.math.ceil((start - inBeat) / inPeriod)) * inPeriod
          val delay = incomingBeat - start
          val nearest = outBeat + kotlin.math.floor((end - span + delay - outBeat) / outPeriod + 0.5) * outPeriod
          val matchedStart = nearest - delay
          val matchedFade = end - matchedStart
          if (nearest >= outBeat && matchedFade > delay && matchedFade <= maxFade) span = matchedFade
        }
      }
    }
    return if (span > 0) Plan((end - span).toLong(), end.toLong(), start.toLong()) else null
  }

  private fun advanceOverlap() {
    val player = deck?.player ?: return
    val outgoing = current ?: return
    val incoming = next ?: return
    val active = fade
    val prepared = standby
    // Once the incoming song is audible, even switching crossfade off applies to the next transition.
    if (active != null && prepared != null) {
      if (!player.isPlaying) {
        prepared.player.pause()
        return
      }
      if (prepared.player.playbackState != Player.STATE_READY) {
        missedFade = true
        cancelOverlap()
        return
      }
      val progress = fadeProgress(active)
      setMix(progress)
      if (!prepared.player.playWhenReady) prepared.player.play()
      // Leave one timer interval before ExoPlayer would advance its fallback playlist.
      if (active.duration * (1.0 - progress) <= 25 * playbackRate) finishOverlap(prepared, incoming)
      return
    }
    if (fadeSeconds == 0.0 || incoming.item.albumRun || missedFade) return
    val plan = transitionPlan(outgoing, incoming) ?: return
    val position = player.currentPosition
    if (prepared != null && player.isPlaying && position >= plan.start) {
      val remaining = plan.end - position
      if (remaining < 200 * playbackRate) {
        missedFade = true
        cancelOverlap()
      } else if (prepared.player.playbackState == Player.STATE_READY) {
        fade = Fade(position, remaining)
        prepared.player.play()
      }
    } else if (prepared == null && position >= plan.start - 5000 * playbackRate && position < plan.end - 200 * playbackRate) {
      standby = Deck(false).also {
        it.player.volume = 0f
        it.player.setMediaSource(incoming.create(), plan.incomingStart)
        it.player.prepare()
      }
    }
  }

  private fun fadeProgress(overlap: Fade): Double {
    val position = deck?.player?.currentPosition ?: overlap.start
    return ((position - overlap.start).toDouble() / overlap.duration).coerceIn(0.0, 1.0)
  }

  private fun setMix(progress: Double) {
    val angle = progress * PI / 2
    deck?.player?.volume = (cos(angle) * sleepLevel).toFloat()
    standby?.player?.volume = (sin(angle) * sleepLevel).toFloat()
  }

  private fun finishOverlap(prepared: Deck, incoming: PlaybackSource) {
    val outgoing = deck
    deck = prepared
    standby = null
    fade = null
    service?.refreshPlayer()
    outgoing?.player?.release()
    prepared.player.setAudioAttributes(attributes, true)
    prepared.player.setHandleAudioBecomingNoisy(true)
    prepared.player.volume = sleepLevel
    if (!prepared.player.playWhenReady) prepared.player.play()
    promote(incoming)
  }

  private fun cancelOverlap() {
    val old = standby
    standby = null
    fade = null
    old?.player?.release()
    deck?.player?.volume = sleepLevel
  }
}
