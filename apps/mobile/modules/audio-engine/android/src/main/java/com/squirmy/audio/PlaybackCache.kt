package com.squirmy.audio

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.system.Os
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceInputStream
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.CacheSpan
import androidx.media3.datasource.cache.CacheWriter
import androidx.media3.datasource.cache.ContentMetadata
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors

// Without an account key Media3 caches by URL, outside the reach of account cleanup.
internal fun shouldCachePlayback(scheme: String?, cacheKey: String?): Boolean =
  cacheKey != null && (scheme == "http" || scheme == "https")

/** Both playback and prefetch use the same cache-key and hole locks. The JS cache owns exported files. */
@UnstableApi
internal class PlaybackCache(private val context: Context, private val emit: AudioEventSink) {
  private val main = Handler(Looper.getMainLooper())
  private val writerQueue = Executors.newSingleThreadExecutor()
  private val exportQueue = Executors.newSingleThreadExecutor()
  private val directory by lazy {
    File(context.cacheDir, "media3-exports").apply {
      mkdirs()
      listFiles()?.forEach { it.delete() }
    }
  }
  private val limit = 256L * 1024 * 1024
  private val cache by lazy {
    SimpleCache(File(context.cacheDir, "media3-streams"), LeastRecentlyUsedCacheEvictor(limit),
      StandaloneDatabaseProvider(context))
  }
  private val playbackFactory by lazy {
    CacheDataSource.Factory().setCache(cache)
      .setUpstreamDataSourceFactory(DefaultDataSource.Factory(context))
      .setFlags(CacheDataSource.FLAG_BLOCK_ON_CACHE or CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
  }
  private val direct = DefaultDataSource.Factory(context)
  private val cached = ResolvingDataSource.Factory(DataSource.Factory { playbackFactory.createDataSource() }) {
    it.buildUpon().setFlags(it.flags or DataSpec.FLAG_ALLOW_CACHE_FRAGMENTATION).build()
  }

  fun dataSource(item: AudioItem): DataSource.Factory =
    if (shouldCachePlayback(Uri.parse(item.url).scheme, item.cacheKey)) cached else direct

  private class Request(val key: String, var url: String) {
    var active = false
    var prefetch = false
    var job: CacheWriter? = null
    var exportPending = false
    var exportDirty = false
    @Volatile var exported = false
    var lastError = "Stream left the playback queue before its cache was complete"
    lateinit var listener: Cache.Listener

    fun spec() = DataSpec.Builder().setKey(key).setUri(url)
      .setFlags(DataSpec.FLAG_ALLOW_CACHE_FRAGMENTATION).build()
  }
  private val requests = mutableMapOf<String, Request>()

  fun setActive(items: List<AudioItem>) {
    val wanted = items.mapNotNull { item -> item.cacheKey?.let { it to item.url } }.toMap()
    for ((key, url) in wanted) request(key, url).active = true
    for (request in requests.values.toList()) {
      request.active = request.key in wanted
      if (!request.active && !request.prefetch) settle(request)
    }
  }

  fun prefetch(key: String, url: String) {
    val request = request(key, url)
    if (request.prefetch || request.exported) return
    request.prefetch = true
    if (request.job != null) return
    val spec = request.spec()
    // The writer and the playback loader contend on the same spans. Play keeps the writer
    // alive while consuming that key even if JS cancels its look-ahead.
    writerQueue.execute {
      val writer = CacheWriter(playbackFactory.createDataSourceForDownloading(), spec, null, null)
      main.post {
        if (requests[key] !== request || (!request.prefetch && !request.active)) writer.cancel()
        else request.job = writer
      }
      val error = runCatching { writer.cache() }.exceptionOrNull()
      main.post {
        if (requests[key] !== request) {
          if (key !in requests) exportQueue.execute { runCatching { cache.removeResource(key) } }
          return@post
        }
        request.job = null
        request.prefetch = false
        if (error != null) request.lastError = "Prefetch stopped before the cache was complete"
        export(request)
      }
    }
  }

  fun cancel(key: String) {
    val request = requests[key] ?: return
    request.prefetch = false
    if (!request.active) settle(request)
  }

  /** Removes cached streams (matching `prefix`, or all when null) not currently active in playback. */
  fun clear(prefix: String? = null) {
    val matches: (String) -> Boolean = { key -> prefix == null || key.startsWith(prefix) }
    for (request in requests.values.toList()) {
      if (!matches(request.key)) continue
      request.prefetch = false
      request.job?.cancel()
      if (!request.active) remove(request)
    }
    val activeKeys = requests.values.filter { it.active }.map { it.key }.toSet()
    exportQueue.execute {
      for (key in cache.keys.toList()) {
        if (matches(key) && key !in activeKeys) runCatching { cache.removeResource(key) }
      }
      if (prefix == null) directory.listFiles()?.forEach { it.delete() }
    }
  }

  private fun request(key: String, url: String): Request {
    requests[key]?.let { it.url = url; return it }
    val request = Request(key, url)
    requests[key] = request
    request.listener = object : Cache.Listener {
      override fun onSpanAdded(cache: Cache, span: CacheSpan) {
        if (request.exported || !isComplete(cache, key)) return
        main.post { if (requests[key] === request) export(request) }
      }
      override fun onSpanRemoved(cache: Cache, span: CacheSpan) = Unit
      override fun onSpanTouched(cache: Cache, old: CacheSpan, updated: CacheSpan) = Unit
    }
    exportQueue.execute {
      cache.addListener(key, request.listener)
      if (!request.exported && isComplete(cache, key)) {
        main.post { if (requests[key] === request) export(request) }
      }
    }
    return request
  }

  private fun isComplete(targetCache: Cache, key: String): Boolean {
    val length = ContentMetadata.getContentLength(targetCache.getContentMetadata(key))
    return length in 1..limit && targetCache.getCachedBytes(key, 0, length) == length
  }

  private fun settle(request: Request) {
    request.job?.cancel()
    if (!request.exported) {
      export(request)
      return
    }
    remove(request)
  }

  private fun remove(request: Request) {
    requests.remove(request.key)
    exportQueue.execute {
      cache.removeListener(request.key, request.listener)
      runCatching { cache.removeResource(request.key) }
    }
  }

  private fun export(request: Request) {
    if (request.exported) return
    if (request.exportPending) {
      request.exportDirty = true
      return
    }
    request.exportPending = true
    val spec = request.spec()
    exportQueue.execute {
      val result = if (request.exported) null
        else runCatching { exportComplete(spec, request.key) }.getOrNull()
      main.post {
        request.exportPending = false
        if (request.exported) {
          result?.delete()
          if (!request.active) remove(request)
          return@post
        }
        if (result != null) {
          request.exported = true
          emit("cacheComplete", mapOf("cacheKey" to request.key,
            "uri" to Uri.fromFile(result).toString(), "bytes" to result.length()))
          if (!request.active) remove(request)
        } else if (request.exportDirty) {
          request.exportDirty = false
          export(request)
        } else if (!request.active && !request.prefetch) {
          remove(request)
          emit("cacheDropped", mapOf("cacheKey" to request.key, "message" to request.lastError))
        }
      }
    }
  }

  private fun exportComplete(spec: DataSpec, key: String): File? {
    val length = ContentMetadata.getContentLength(cache.getContentMetadata(key))
    if (length !in 1..limit || cache.getCachedBytes(key, 0, length) != length) return null
    val singleSpanFile = cache.getCachedSpans(key)
      .singleOrNull()
      ?.takeIf { it.isCached && it.position == 0L && it.length == length }
      ?.file
      ?.takeIf { it.isFile && it.length() == length }
    if (singleSpanFile != null) {
      exportSingleSpan(singleSpanFile, length)?.let { return it }
    }
    val file = File.createTempFile("stream-", ".audio", directory)
    try {
      val source = CacheDataSource.Factory().setCache(cache).setCacheWriteDataSinkFactory(null).createDataSource()
      DataSourceInputStream(source, spec.subrange(0, length)).use { input ->
        val written = file.outputStream().use { output -> input.copyTo(output, bufferSize = 64 * 1024) }
        if (written != length) throw IOException("Incomplete cache export")
      }
      return file
    } catch (error: IOException) {
      file.delete()
      throw error
    }
  }

  /** Hard-links a single contiguous cache span on the same volume, falling back to channel transfer. */
  private fun exportSingleSpan(sourceFile: File, length: Long): File? {
    val linked = File(directory, "stream-${UUID.randomUUID()}.audio")
    val hardLinked = runCatching {
      Os.link(sourceFile.absolutePath, linked.absolutePath)
      linked.length() == length
    }.getOrDefault(false)
    if (hardLinked) return linked
    linked.delete()
    val copied = File.createTempFile("stream-", ".audio", directory)
    try {
      FileInputStream(sourceFile).channel.use { src ->
        FileOutputStream(copied).channel.use { dst ->
          var position = 0L
          while (position < length) {
            val count = src.transferTo(position, length - position, dst)
            if (count <= 0L) throw IOException("Incomplete span export")
            position += count
          }
        }
      }
      if (copied.length() != length) throw IOException("Incomplete span export")
      return copied
    } catch (_: IOException) {
      copied.delete()
      return null
    }
  }
}
