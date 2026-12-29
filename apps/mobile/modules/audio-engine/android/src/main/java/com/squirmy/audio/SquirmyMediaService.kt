package com.squirmy.audio

import android.app.PendingIntent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.Timeline
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.source.ForwardingTimeline
import androidx.media3.session.CommandButton
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.facebook.react.ReactApplication
import com.facebook.react.interfaces.fabric.ReactSurface
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

private const val QUEUE = "squirmy:queue"
private val favoriteCommand = SessionCommand("com.squirmy.audio.FAVORITE", Bundle.EMPTY)

@UnstableApi
class SquirmyMediaService : MediaLibraryService() {
  private lateinit var engine: AndroidAudioEngine
  private lateinit var session: MediaLibrarySession
  private lateinit var player: SessionPlayer

  private var resumeRoot: ReactSurface? = null
  @Volatile internal var hasResumeRoot: Boolean = false
    private set

  private val main = Handler(Looper.getMainLooper())
  private val resumeTimeout = ResumeTimeout(
    { main.postDelayed(it, 30_000) }, { main.removeCallbacks(it) }, ::stopResumeRoot,
  )

  internal fun updateResumeTimeout() {
    if (!hasResumeRoot) return
    val deck = engine.existingPlayer
    resumeTimeout.update(engine.resuming, deck?.playWhenReady == true, deck?.playbackState ?: Player.STATE_IDLE)
  }

  // The Activity mounts its own session client. Preserve the user's active Play request
  // across that handoff only; opening the app after a pause, end or interruption must stay paused.
  internal fun handOffToActivity() {
    if (resumeRoot == null) return
    if (engine.hasActivePlayRequest()) {
      val pending = engine.pendingResume
      val account = if (pending != null) pending.account else engine.recent.account
      val id = engine.activeHeldEntryId() ?: pending?.entryId ?: engine.shownEntryId()
      if (account != null && id != null) {
        engine.activityResume = mapOf("account" to account, "entryId" to id)
      }
    }
    stopResumeRoot()
  }

  internal fun stopResumeRoot() {
    hasResumeRoot = false
    resumeTimeout.clear()
    engine.clearPendingResume()
    resumeRoot?.stop()
    resumeRoot = null
    player.refresh()
  }

  override fun onCreate() {
    super.onCreate()
    engine = AndroidAudioEngine.get(this)
    player = SessionPlayer(engine)
    val builder = MediaLibrarySession.Builder(this, player, Library())
    packageManager.getLaunchIntentForPackage(packageName)?.let { intent ->
      builder.setSessionActivity(PendingIntent.getActivity(this, 0, intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }
    session = builder.build()
    engine.service = this
    addSession(session)
    refreshFavorite()
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? {
    val allowed = MediaSessionPolicy.canLookup(controllerInfo.isTrusted, controllerInfo.packageName,
      controllerInfo.uid, packageName)
    return if (allowed) session else null
  }

  override fun onDestroy() {
    stopResumeRoot()
    engine.service = null
    session.release()
    player.detach()
    super.onDestroy()
  }

  internal fun refreshPlayer() = player.refresh()
  internal fun refreshLibrary() = session.notifyChildrenChanged(QUEUE, engine.browseItems().size, null)
  internal fun refreshFavorite() {
    val favorite = engine.favorite
    session.setMediaButtonPreferences(if (favorite == null) emptyList() else listOf(
      CommandButton.Builder(if (favorite.active) CommandButton.ICON_HEART_FILLED else CommandButton.ICON_HEART_UNFILLED)
        .setDisplayName(favorite.label)
        .setSessionCommand(favoriteCommand)
        .setSlots(CommandButton.SLOT_OVERFLOW)
        .build()
    ))
  }

  private inner class Library : MediaLibrarySession.Callback {
    override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
      if (!MediaSessionPolicy.canConnect(controller.isTrusted, controller.packageName, packageName)) {
        return MediaSession.ConnectionResult.reject()
      }
      return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
        .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS
          .buildUpon().add(favoriteCommand).build()).build()
    }

    override fun onGetLibraryRoot(session: MediaLibrarySession, browser: MediaSession.ControllerInfo,
      params: LibraryParams?): ListenableFuture<LibraryResult<MediaItem>> =
      Futures.immediateFuture(LibraryResult.ofItem(root, params))

    override fun onGetItem(session: MediaLibrarySession, browser: MediaSession.ControllerInfo,
      mediaId: String): ListenableFuture<LibraryResult<MediaItem>> {
      val item = if (mediaId == QUEUE) root else engine.browseItems().find { it.mediaId == mediaId }
        ?: engine.recent.item()?.takeIf { it.mediaId == mediaId }
      return Futures.immediateFuture(if (item == null) LibraryResult.ofError(SessionError.ERROR_BAD_VALUE)
      else LibraryResult.ofItem(item, null))
    }

    override fun onGetChildren(session: MediaLibrarySession, browser: MediaSession.ControllerInfo,
      parentId: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
      val items = if (parentId == QUEUE) engine.browseItems() else emptyList()
      val start = (page.toLong() * pageSize).coerceIn(0, items.size.toLong()).toInt()
      val end = (start.toLong() + pageSize).coerceIn(start.toLong(), items.size.toLong()).toInt()
      return Futures.immediateFuture(LibraryResult.ofItemList(items.subList(start, end), params))
    }

    override fun onSetMediaItems(mediaSession: MediaSession, controller: MediaSession.ControllerInfo,
      mediaItems: List<MediaItem>, startIndex: Int, startPositionMs: Long): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
      val id = mediaItems.getOrNull(startIndex.coerceAtLeast(0))?.mediaId
      val item = engine.browseItems().find { it.mediaId == id }
      if (item == null) {
        return if (id != null && id == engine.recent.entryId) onPlaybackResumption(mediaSession, controller, true)
        else Futures.immediateFailedFuture(IllegalArgumentException("Unknown queue entry"))
      }
      return Futures.immediateFuture(MediaSession.MediaItemsWithStartPosition(listOf(item), 0, startPositionMs))
    }

    // Media3 maps the system browser's EXTRA_RECENT root to this callback on a cold start.
    override fun onPlaybackResumption(mediaSession: MediaSession, controller: MediaSession.ControllerInfo,
      isForPlayback: Boolean): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
      val item = engine.recent.browserItem()
        ?: return Futures.immediateFailedFuture(IllegalStateException("No recent session"))
      if (isForPlayback && !engine.sessionAttached && resumeRoot == null) {
        val host = (application as ReactApplication).reactHost
          ?: return Futures.immediateFailedFuture(IllegalStateException("No playback host"))
        val account = engine.recent.account
        val requestId = engine.beginPendingResume(account, item.mediaId)
        val request = Bundle().apply {
          putString("account", account)
          putString("entryId", item.mediaId)
          putString("requestId", requestId)
        }
        hasResumeRoot = true
        player.refresh()
        updateResumeTimeout()
        resumeRoot = host.createSurface(this@SquirmyMediaService, "SquirmyMediaResume", request).also { it.start() }
      }
      return Futures.immediateFuture(MediaSession.MediaItemsWithStartPosition(listOf(item), 0, engine.recent.positionMs))
    }

    override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo,
      command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
      val favorite = engine.favorite
      if (command != favoriteCommand || favorite == null || favorite.entryId != engine.shownEntryId()) {
        return Futures.immediateFuture(SessionResult(SessionError.ERROR_NOT_SUPPORTED))
      }
      engine.remote("favorite")
      return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
    }
  }

  private val root = MediaItem.Builder().setMediaId(QUEUE).setMediaMetadata(
    MediaMetadata.Builder().setTitle("Squirmy Queue").setIsBrowsable(true).setIsPlayable(false).build()
  ).build()
}

@UnstableApi
internal object MediaSessionPolicy {
  fun canConnect(trusted: Boolean, caller: String, app: String): Boolean = trusted || caller == app

  // Media3 uses a placeholder for platform browser binds and cold media buttons.
  // Only the lookup gets this exception. onConnect still checks the actual controller.
  fun canLookup(trusted: Boolean, caller: String, uid: Int, app: String): Boolean =
    canConnect(trusted, caller, app) ||
      (uid < 0 && caller == MediaSession.ControllerInfo.LEGACY_CONTROLLER_PACKAGE_NAME)

  inline fun addItemCommands(shownId: String?, recentId: String?, add: (Int) -> Unit) {
    // Media3 needs a set command to call onPlaybackResumption on an empty timeline.
    // A saved entry alone cannot handle skip commands until the session attaches.
    if (shownId != null || recentId != null) add(Player.COMMAND_SET_MEDIA_ITEM)
    if (shownId != null) {
      add(Player.COMMAND_SEEK_TO_NEXT)
      add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
      add(Player.COMMAND_SEEK_TO_PREVIOUS)
      add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
    }
  }
}

/** Lightweight placeholder until the engine creates its first ExoPlayer deck. */
@UnstableApi
private class IdleSessionPlayer(looper: Looper = Looper.getMainLooper()) : SimpleBasePlayer(looper) {
  private val idleCommands = Player.Commands.Builder()
    .addAll(
      Player.COMMAND_PLAY_PAUSE,
      Player.COMMAND_PREPARE,
      Player.COMMAND_STOP,
      Player.COMMAND_SEEK_TO_DEFAULT_POSITION,
      Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
      Player.COMMAND_SEEK_BACK,
      Player.COMMAND_SEEK_FORWARD,
      Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
      Player.COMMAND_GET_TIMELINE,
      Player.COMMAND_GET_METADATA,
      Player.COMMAND_GET_AUDIO_ATTRIBUTES,
      Player.COMMAND_GET_TRACKS,
      Player.COMMAND_RELEASE,
    )
    .build()

  override fun getState(): State = State.Builder()
    .setAvailableCommands(idleCommands)
    .build()
}

/** A stable session player even before a deck exists or when an overlap promotes the other ExoPlayer. */
@UnstableApi
private class SessionPlayer(private val engine: AndroidAudioEngine) :
  ForwardingSimpleBasePlayer(engine.existingPlayer ?: IdleSessionPlayer()) {
  fun refresh() {
    engine.existingPlayer?.let { target ->
      if (getPlayer() !== target) setPlayer(target)
    }
    invalidateState()
  }

  fun detach() { release() }

  override fun getState(): State {
    val state = super.getState()
    val shownId = engine.shownEntryId()
    val commands = state.availableCommands.buildUpon()
      .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
      .remove(Player.COMMAND_SET_MEDIA_ITEM)
      .remove(Player.COMMAND_SET_REPEAT_MODE)
      .remove(Player.COMMAND_SET_SHUFFLE_MODE)
      .remove(Player.COMMAND_SET_SPEED_AND_PITCH)
      .remove(Player.COMMAND_SET_VOLUME)
      .remove(Player.COMMAND_SET_PLAYLIST_METADATA)
    MediaSessionPolicy.addItemCommands(shownId, engine.recent.entryId) { commands.add(it) }
    // Media3's Commands.Builder is single-use, including on the saved-track path at startup.
    val availableCommands = commands.build()
    val player = getPlayer()
    // Before a decoder is ready, publish the saved track and its clock together. A held
    // silence source has its own zero-based timeline, unrelated to the song being restored.
    val recent = if ((engine.sessionAttached || engine.resuming) && (player.currentMediaItem == null ||
      player.currentMediaItem?.mediaId != shownId)) engine.recent.item() else null
    if (recent != null && recent.mediaId == shownId) {
      val data = MediaItemData.Builder(recent.mediaId).setMediaItem(recent)
        .setDurationUs(recent.mediaMetadata.durationMs?.times(1000) ?: C.TIME_UNSET)
        .setIsSeekable(true).build()
      val buffering = engine.resuming || player.playWhenReady
      return State.Builder().setAvailableCommands(availableCommands)
        .setPlaylist(listOf(data)).setCurrentMediaItemIndex(0)
        .setContentPositionMs(engine.recent.positionMs)
        .setPlaybackState(if (buffering) Player.STATE_BUFFERING else Player.STATE_READY)
        .setPlayWhenReady(buffering, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST).build()
    }
    val builder = state.buildUpon().setAvailableCommands(availableCommands)
    val held = engine.heldMetadata
    if (held != null) {
      builder.setPlaylist(player.currentTimeline, Tracks.EMPTY, held)
    } else if (KnownLengthTimeline.needed(player.currentTimeline)) {
      builder.setPlaylist(KnownLengthTimeline(player.currentTimeline), player.currentTracks, player.mediaMetadata)
    }
    return builder.build()
  }

  override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
    if (engine.resuming) {
      if (!playWhenReady) engine.service?.stopResumeRoot()
    } else engine.remote(if (playWhenReady) "play" else "pause")
    return Futures.immediateVoidFuture()
  }

  override fun handlePrepare(): ListenableFuture<*> = Futures.immediateVoidFuture()

  override fun handleStop(): ListenableFuture<*> = handleSetPlayWhenReady(false)

  override fun handleSetMediaItems(mediaItems: List<MediaItem>, startIndex: Int,
    startPositionMs: Long): ListenableFuture<*> {
    if (engine.resuming) return Futures.immediateVoidFuture()
    val id = mediaItems.getOrNull(startIndex.coerceAtLeast(0))?.mediaId
    if (id != null && id != engine.shownEntryId() && engine.browseItems().any { it.mediaId == id }) {
      engine.remote("next")
    } else if (id == engine.shownEntryId() && startPositionMs != C.TIME_UNSET) {
      engine.remote("seek", startPositionMs.coerceAtLeast(0))
    }
    return Futures.immediateVoidFuture()
  }

  override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
    when (seekCommand) {
      Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> engine.remote("next")
      Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> engine.remote("previous")
      Player.COMMAND_SEEK_BACK -> engine.remote("seek", (currentPosition - seekBackIncrement).coerceAtLeast(0))
      Player.COMMAND_SEEK_FORWARD -> engine.remote("seek", currentPosition + seekForwardIncrement)
      Player.COMMAND_SEEK_TO_MEDIA_ITEM -> {
        if (mediaItemIndex == currentMediaItemIndex) engine.remote("seek", positionMs.coerceAtLeast(0))
        else if (mediaItemIndex > currentMediaItemIndex) engine.remote("next")
        else if (mediaItemIndex >= 0) engine.remote("previous")
      }
      else -> engine.remote("seek", positionMs.coerceAtLeast(0))
    }
    return Futures.immediateVoidFuture()
  }

  override fun handleRelease(): ListenableFuture<*> {
    // Swapping detaches the forwarding listener without releasing the engine's deck.
    val detached = object : androidx.media3.common.SimpleBasePlayer(applicationLooper) {
      override fun getState(): State = State.Builder().build()
    }
    setPlayer(detached)
    return super.handleRelease()
  }
}

/**
 * A song streamed from a live transcode, for the media session: an ordinary song of the length
 * its metadata gives, not a live stream. Such a stream comes with no length and carries no
 * duration, so ExoPlayer calls it live, and Media3 then publishes no position, a speed of 0 and
 * no seek for it: the notification and the lock screen lost their progress bar for the whole
 * song (seen after Play now, which starts a song that was not cached ahead). ExoPlayer still
 * plays it as it was; only what the session says about it changes. Whether it can seek stays
 * ExoPlayer's to say: a transcode that is still arriving cannot.
 */
@UnstableApi
private class KnownLengthTimeline(timeline: Timeline) : ForwardingTimeline(timeline) {
  override fun getWindow(windowIndex: Int, window: Window, defaultPositionProjectionUs: Long): Window {
    super.getWindow(windowIndex, window, defaultPositionProjectionUs)
    if (window.isLive) {
      window.liveConfiguration = null
      window.isDynamic = false
      if (window.durationUs == C.TIME_UNSET) {
        window.mediaItem.mediaMetadata.durationMs?.let { window.durationUs = it * 1000 }
      }
    }
    return window
  }

  companion object {
    fun needed(timeline: Timeline): Boolean {
      val window = Timeline.Window()
      return (0 until timeline.windowCount).any { timeline.getWindow(it, window).isLive }
    }
  }
}
