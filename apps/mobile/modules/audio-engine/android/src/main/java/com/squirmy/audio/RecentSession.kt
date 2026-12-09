package com.squirmy.audio

import android.content.Context
import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaConstants

/** The system browser can ask before React starts or the server is reachable. No stream URLs or tokens. */
@UnstableApi
internal class RecentSession(context: Context) {
  private val prefs = context.getSharedPreferences("media-resumption", Context.MODE_PRIVATE)
  val account: String? get() = prefs.getString("account", null)
  val entryId: String? get() = prefs.getString("entry", null)
  val positionMs: Long get() = prefs.getLong("position", 0)
  private var cachedItem: MediaItem? = null
  private var lastMetadata: NowPlayingItem? = null

  fun select(account: String?) {
    if (this.account == account) return
    prefs.edit().clear().putString("account", account).apply()
    cachedItem = null
    lastMetadata = null
  }

  fun update(id: String?, item: NowPlayingItem?, position: Long) {
    if (account == null) return
    if (id != null && id == entryId && (item == null || item == lastMetadata)) {
      this.position(id, position)
      return
    }
    lastMetadata = item
    if (item == null || id == null) {
      if (entryId != null) prefs.edit().clear().putString("account", account).apply()
    } else {
      prefs.edit().putString("entry", id).putString("title", item.title)
        .putString("artist", item.artist).putString("album", item.album)
        .putString("art", item.artworkUrl).putLong("duration", item.durationMs.toLong())
        .putLong("position", position.coerceAtLeast(0)).apply()
    }
    cachedItem = null
  }

  fun position(id: String, position: Long) {
    if (entryId == id && position >= 0 && position != positionMs) {
      prefs.edit().putLong("position", position).apply()
    }
  }

  fun item(): MediaItem? {
    cachedItem?.let { return it }
    val id = entryId ?: return null
    val duration = prefs.getLong("duration", 0).takeIf { it > 0 }
    val metadata = MediaMetadata.Builder().setTitle(prefs.getString("title", null))
      .setArtist(prefs.getString("artist", null)).setAlbumTitle(prefs.getString("album", null))
      .setDurationMs(duration).setIsBrowsable(false).setIsPlayable(true)
    val art = prefs.getString("art", null)?.let(Uri::parse)
    attachArtwork(metadata, art)
    return MediaItem.Builder().setMediaId(id).setMediaMetadata(metadata.build()).build().also { cachedItem = it }
  }

  fun browserItem(): MediaItem? {
    val item = item() ?: return null
    val duration = item.mediaMetadata.durationMs ?: return item
    val extras = Bundle().apply {
      putInt(MediaConstants.EXTRAS_KEY_COMPLETION_STATUS, if (positionMs > 0) MediaConstants.EXTRAS_VALUE_COMPLETION_STATUS_PARTIALLY_PLAYED
        else MediaConstants.EXTRAS_VALUE_COMPLETION_STATUS_NOT_PLAYED)
      putDouble(MediaConstants.EXTRAS_KEY_COMPLETION_PERCENTAGE, (positionMs.toDouble() / duration).coerceIn(0.0, 1.0))
    }
    return item.buildUpon().setMediaMetadata(item.mediaMetadata.buildUpon().setExtras(extras).build()).build()
  }
}

/** System UI cannot open the app's private file URIs. Send a kept cover's bytes with the metadata. */
@UnstableApi
internal fun attachArtwork(builder: MediaMetadata.Builder, artwork: Uri?) {
  if (artwork?.scheme != "file") {
    builder.setArtworkUri(artwork)
    return
  }
  val file = artwork.path?.let { java.io.File(it) } ?: return
  try {
    if (file.isFile && file.length() in 1..2L * 1024 * 1024) {
      builder.setArtworkData(file.readBytes(), MediaMetadata.PICTURE_TYPE_FRONT_COVER)
    }
  } catch (_: java.io.IOException) {
    // The cached copy may have been evicted.
  }
}
