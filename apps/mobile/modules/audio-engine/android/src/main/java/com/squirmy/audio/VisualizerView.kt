package com.squirmy.audio

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.SurfaceTexture
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.opengl.GLES30
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.TextureView
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Full-screen & ambient OpenGL ES 3.0 GPU visualizer view hosting a `TextureView` + dedicated
 * `GLThread` using `EGL14`. Reads live clock-synced audio directly from `Spectrum.richSnapshot`
 * (or `RemoteVisualizerBus` when `remote == true`) on the GL thread with zero JS per-frame
 * round-trips, and falls back to `TrackSonic` beat-grid synthesis when audio is unavailable.
 */
class VisualizerView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext),
  TextureView.SurfaceTextureListener {

  private companion object {
    const val COVER_MAX_DIM = 256
    const val COVER_MAX_BYTES = 8 * 1024 * 1024
    const val CONNECT_TIMEOUT_MS = 8_000
    const val READ_TIMEOUT_MS = 8_000
    const val POWER_CHECK_INTERVAL_NS = 2_000_000_000L
    const val FRAME_NS_30FPS = 33_333_333L
    const val FRAME_NS_PAUSED = 50_000_000L

    val coverExecutor = Executors.newFixedThreadPool(2) { runnable ->
      Thread(runnable, "squirmy-visualizer-cover").apply { isDaemon = true }
    }
  }

  private data class RenderConfig(
    val mode: VisualizerMode,
    val playing: Boolean,
    val overlayDim: Float,
    val reducedMotion: Boolean,
    val ambient: Boolean,
    val lightMode: Boolean,
    val palette: VisualizerPalette,
    val beatInput: VisualizerBeatInput,
    val positionMs: Double,
    val positionAt: Double,
    val positionUpdatedMs: Long,
    val playbackRate: Double,
    val remote: Boolean,
    val serverOffsetMs: Double,
  )

  private data class CoverUpdate(
    val generation: Long,
    val image: DecodedRgbaImage?,
  )

  private val mainHandler = Handler(Looper.getMainLooper())
  private val textureView = TextureView(context).apply {
    isOpaque = true
    surfaceTextureListener = this@VisualizerView
  }
  private val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
  private val dpr = resources.displayMetrics.density.coerceAtLeast(1f)

  // Prop state guarded by stateLock (never held across GL or network I/O).
  private val stateLock = Any()
  private var modeProp = VisualizerMode.LIQUID_AURA
  private var playingProp = false
  private var overlayDimProp = 0f
  private var reducedMotionProp = false
  private var ambientProp = false
  private var lightModeProp = false
  private var explicitPaletteProp: VisualizerPalette? = null
  private var thumbhashProp: String? = null
  private var thumbhashPalette: VisualizerPalette? = null
  private var thumbhashImage: DecodedRgbaImage? = null
  private var coverUriProp: String? = null
  private var coverPalette: VisualizerPalette? = null
  private var coverLoadedForCurrentUri = false
  private var pendingCoverUpdate: CoverUpdate? = null
  private val coverUpdateSeq = AtomicLong(0L)
  private val coverLoadGen = AtomicLong(0L)

  private var bpmProp: Double? = null
  private var beatOffsetMsProp: Double? = null
  private var energyProp: Double? = null
  private var danceabilityProp: Double? = null
  private var introEndMsProp: Double? = null
  private var outroStartMsProp: Double? = null
  private var keyIndexProp: Int? = null
  private var positionMsProp = 0.0
  private var positionAtProp = 0.0
  private var positionUpdatedMs = 0L
  private var playbackRateProp = 1.0
  private var remoteProp = false
  private var coveredProp = false
  private var serverOffsetMsProp = 0.0

  // Lifecycle & GL thread state guarded by lifecycleLock.
  private val lifecycleLock = Any()
  private var attached = false
  private var visible = true
  private var surfaceTexture: SurfaceTexture? = null
  private var surfaceWidth = 0
  private var surfaceHeight = 0
  private var observingRich = false
  private var glThread: GlRenderThread? = null
  @Volatile private var es3Unavailable = false
  @Volatile private var animatorsOffLegacy = false

  override val shouldUseAndroidLayout: Boolean = true

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    addView(textureView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  // ---------------------------------------------------------------------------
  // Props (1-to-1 with Apple VisualizerView.swift)
  // ---------------------------------------------------------------------------

  fun setMode(mode: String?) {
    val parsed = VisualizerMode.fromId(mode)
    synchronized(stateLock) {
      if (modeProp == parsed) return
      modeProp = parsed
    }
    notifyDirtyFrame()
  }

  fun setPlaying(playing: Boolean) {
    synchronized(stateLock) {
      if (playingProp == playing) return
      playingProp = playing
    }
    updateRichObservation()
    notifyDirtyFrame()
  }

  fun setOverlayDim(dim: Float) {
    val clamped = dim.coerceIn(0f, 1f)
    synchronized(stateLock) {
      if (overlayDimProp == clamped) return
      overlayDimProp = clamped
    }
    if (es3Unavailable) applyFallbackBackground()
    notifyDirtyFrame()
  }

  fun setReducedMotion(reduced: Boolean) {
    synchronized(stateLock) {
      if (reducedMotionProp == reduced) return
      reducedMotionProp = reduced
    }
    notifyDirtyFrame()
  }

  fun setAmbient(ambient: Boolean) {
    synchronized(stateLock) {
      if (ambientProp == ambient) return
      ambientProp = ambient
    }
    notifyDirtyFrame()
  }

  fun setLightMode(light: Boolean) {
    synchronized(stateLock) {
      if (lightModeProp == light) return
      lightModeProp = light
    }
    if (es3Unavailable) applyFallbackBackground()
    notifyDirtyFrame()
  }

  fun setPalette(raw: Any?) {
    val parsed = parsePaletteProp(raw)
    synchronized(stateLock) {
      if (explicitPaletteProp == parsed) return
      explicitPaletteProp = parsed
    }
    if (es3Unavailable) applyFallbackBackground()
    notifyDirtyFrame()
  }

  fun setThumbhash(hash: String?) {
    val normalized = hash?.trim()?.takeIf { it.isNotEmpty() }
    var cleared = false
    synchronized(stateLock) {
      if (thumbhashProp == normalized) return
      thumbhashProp = normalized
      if (normalized == null) {
        thumbhashImage = null
        thumbhashPalette = null
        if (!coverLoadedForCurrentUri) {
          pendingCoverUpdate = CoverUpdate(coverUpdateSeq.incrementAndGet(), null)
        }
        cleared = true
      }
    }
    if (cleared) {
      if (es3Unavailable) applyFallbackBackground()
      notifyDirtyFrame()
      return
    }
    // Decode immediately (~0.5 ms DCT) so colors & Cover Stage appear before full art loads.
    val decoded = decodeThumbHashRgba(normalized!!)
    synchronized(stateLock) {
      if (thumbhashProp != normalized) return
      thumbhashImage = decoded
      thumbhashPalette = decoded?.let { extractVisualizerPalette(it.rgba) }
      if (!coverLoadedForCurrentUri) {
        pendingCoverUpdate = CoverUpdate(coverUpdateSeq.incrementAndGet(), decoded)
      }
    }
    if (es3Unavailable) applyFallbackBackground()
    notifyDirtyFrame()
  }

  fun setCoverUri(uri: String?) {
    val normalized = uri?.trim()?.takeIf { it.isNotEmpty() }
    val gen: Long
    synchronized(stateLock) {
      if (coverUriProp == normalized) return
      coverUriProp = normalized
      coverLoadedForCurrentUri = false
      coverPalette = null
      gen = coverLoadGen.incrementAndGet()
      // Show ThumbHash immediately while the full cover bitmap loads (or clear if neither is set).
      pendingCoverUpdate = CoverUpdate(coverUpdateSeq.incrementAndGet(), thumbhashImage)
    }
    if (es3Unavailable) applyFallbackBackground()
    notifyDirtyFrame()

    if (normalized == null) return
    coverExecutor.execute {
      val image = loadCoverRgba(normalized) ?: return@execute
      if (coverLoadGen.get() != gen) return@execute
      val extracted = extractVisualizerPalette(image.rgba)
      synchronized(stateLock) {
        if (coverLoadGen.get() != gen) return@execute
        coverLoadedForCurrentUri = true
        coverPalette = extracted
        pendingCoverUpdate = CoverUpdate(coverUpdateSeq.incrementAndGet(), image)
      }
      if (es3Unavailable) {
        mainHandler.post { applyFallbackBackground() }
      }
      notifyDirtyFrame()
    }
  }

  fun setBpm(bpm: Double?) {
    synchronized(stateLock) { bpmProp = bpm }
  }

  fun setBeatOffsetMs(offsetMs: Double?) {
    synchronized(stateLock) { beatOffsetMsProp = offsetMs }
  }

  fun setEnergy(energy: Double?) {
    synchronized(stateLock) { energyProp = energy }
  }

  fun setDanceability(danceability: Double?) {
    synchronized(stateLock) { danceabilityProp = danceability }
  }

  fun setIntroEndMs(introEndMs: Double?) {
    synchronized(stateLock) { introEndMsProp = introEndMs }
  }

  fun setOutroStartMs(outroStartMs: Double?) {
    synchronized(stateLock) { outroStartMsProp = outroStartMs }
  }

  fun setKeyIndex(keyIndex: Int?) {
    synchronized(stateLock) { keyIndexProp = keyIndex }
  }

  fun setPositionMs(positionMs: Double) {
    synchronized(stateLock) {
      positionMsProp = positionMs
      positionUpdatedMs = System.currentTimeMillis()
    }
  }

  fun setPositionAt(positionAt: Double) {
    synchronized(stateLock) { positionAtProp = positionAt }
  }

  fun setPlaybackRate(rate: Double) {
    synchronized(stateLock) { playbackRateProp = if (rate.isFinite() && rate > 0.0) rate else 1.0 }
  }

  fun setRemote(remote: Boolean) {
    synchronized(stateLock) {
      if (remoteProp == remote) return
      remoteProp = remote
    }
    updateRichObservation()
    notifyDirtyFrame()
  }

  fun setCovered(covered: Boolean) {
    synchronized(stateLock) {
      if (coveredProp == covered) return
      coveredProp = covered
    }
    updateRunState()
  }

  fun setServerOffsetMs(offsetMs: Double) {
    synchronized(stateLock) { serverOffsetMsProp = if (offsetMs.isFinite()) offsetMs else 0.0 }
  }

  // ---------------------------------------------------------------------------
  // View & Surface Lifecycle
  // ---------------------------------------------------------------------------

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    val w = (r - l).coerceAtLeast(0)
    val h = (b - t).coerceAtLeast(0)
    if (textureView.visibility != View.GONE) {
      textureView.measure(
        MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY),
      )
      textureView.layout(0, 0, w, h)
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      animatorsOffLegacy =
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }
    synchronized(lifecycleLock) {
      attached = true
      if (textureView.isAvailable && surfaceTexture == null) {
        surfaceTexture = textureView.surfaceTexture
        surfaceWidth = textureView.width
        surfaceHeight = textureView.height
      }
    }
    updateRunState()
  }

  override fun onDetachedFromWindow() {
    synchronized(lifecycleLock) {
      attached = false
    }
    stopGlThread()
    updateRichObservation()
    super.onDetachedFromWindow()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    synchronized(lifecycleLock) {
      visible = isVisible
    }
    updateRunState()
  }

  override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
    synchronized(lifecycleLock) {
      surfaceTexture = surface
      surfaceWidth = width
      surfaceHeight = height
    }
    updateRunState()
  }

  override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
    val thread: GlRenderThread?
    synchronized(lifecycleLock) {
      surfaceTexture = surface
      surfaceWidth = width
      surfaceHeight = height
      thread = glThread
    }
    thread?.onResize(width, height)
  }

  override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
    synchronized(lifecycleLock) {
      surfaceTexture = null
      surfaceWidth = 0
      surfaceHeight = 0
    }
    stopGlThread()
    updateRichObservation()
    return true
  }

  override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit

  private fun isCovered(): Boolean = synchronized(stateLock) { coveredProp }

  private fun updateRunState() {
    val shouldRender: Boolean
    val surface: SurfaceTexture?
    val w: Int
    val h: Int
    var thread: GlRenderThread?
    synchronized(lifecycleLock) {
      surface = surfaceTexture
      w = surfaceWidth
      h = surfaceHeight
      shouldRender = !es3Unavailable && attached && visible && !isCovered() && surface != null && w > 0 && h > 0
      thread = glThread
      if (shouldRender && thread == null) {
        val created = GlRenderThread(surface!!, w, h)
        glThread = created
        created.start()
        thread = created
      }
    }
    thread?.setPaused(!shouldRender)
    updateRichObservation()
  }

  private fun stopGlThread() {
    val thread = synchronized(lifecycleLock) {
      glThread.also { glThread = null }
    }
    thread?.stopAndJoin()
  }

  private fun updateRichObservation() {
    val active: Boolean
    synchronized(lifecycleLock) {
      val cfgRemote: Boolean
      val cfgCovered: Boolean
      synchronized(stateLock) {
        cfgRemote = remoteProp
        cfgCovered = coveredProp
      }
      val shouldObserve = !es3Unavailable && attached && visible && !cfgCovered && surfaceTexture != null && !cfgRemote
      if (observingRich == shouldObserve) return
      observingRich = shouldObserve
      active = shouldObserve
    }
    if (active) Spectrum.addRichObserver() else Spectrum.removeRichObserver()
  }

  private fun notifyDirtyFrame() {
    val thread = synchronized(lifecycleLock) { glThread }
    thread?.markDirty()
  }

  private fun snapshotConfig(): RenderConfig = synchronized(stateLock) {
    val effectivePalette = explicitPaletteProp ?: coverPalette ?: thumbhashPalette ?: defaultVisualizerPalette()
    RenderConfig(
      mode = modeProp,
      playing = playingProp,
      overlayDim = overlayDimProp,
      reducedMotion = reducedMotionProp,
      ambient = ambientProp,
      lightMode = lightModeProp,
      palette = effectivePalette,
      beatInput = VisualizerBeatInput(
        bpm = bpmProp,
        beatOffsetMs = beatOffsetMsProp,
        energy = energyProp,
        danceability = danceabilityProp,
        introEndMs = introEndMsProp,
        outroStartMs = outroStartMsProp,
        keyIndex = keyIndexProp,
      ),
      positionMs = positionMsProp,
      positionAt = positionAtProp,
      positionUpdatedMs = positionUpdatedMs,
      playbackRate = playbackRateProp,
      remote = remoteProp,
      serverOffsetMs = serverOffsetMsProp,
    )
  }

  private fun consumeCoverUpdate(lastSeenSeq: Long): CoverUpdate? = synchronized(stateLock) {
    val update = pendingCoverUpdate
    if (update != null && update.generation > lastSeenSeq) update else null
  }

  private fun currentCoverImageForInit(): CoverUpdate? = synchronized(stateLock) {
    pendingCoverUpdate ?: thumbhashImage?.let { CoverUpdate(coverUpdateSeq.get(), it) }
  }

  private fun isSystemReducedMotion(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) !ValueAnimator.areAnimatorsEnabled()
    else animatorsOffLegacy

  private fun isPowerSaveMode(): Boolean =
    try {
      powerManager?.isPowerSaveMode == true
    } catch (_: Throwable) {
      false
    }

  private fun onEs3Unavailable() {
    es3Unavailable = true
    updateRichObservation()
    mainHandler.post {
      textureView.visibility = View.GONE
      applyFallbackBackground()
    }
  }

  private fun applyFallbackBackground() {
    val cfg = snapshotConfig()
    val pal = cfg.palette
    fun toArgb(c: RgbColor, dim: Float, light: Boolean): Int {
      var r = c.r
      var g = c.g
      var b = c.b
      if (light) {
        r = 0.95f * 0.58f + r * 0.42f
        g = 0.94f * 0.58f + g * 0.42f
        b = 0.96f * 0.58f + b * 0.42f
      } else {
        val gain = 1f - dim * 0.58f
        r *= gain
        g *= gain
        b *= gain
      }
      return Color.rgb(
        (r.coerceIn(0f, 1f) * 255f).roundToInt(),
        (g.coerceIn(0f, 1f) * 255f).roundToInt(),
        (b.coerceIn(0f, 1f) * 255f).roundToInt(),
      )
    }
    background = GradientDrawable(
      GradientDrawable.Orientation.TL_BR,
      intArrayOf(
        toArgb(pal.ground, cfg.overlayDim, cfg.lightMode),
        toArgb(pal.primary, cfg.overlayDim, cfg.lightMode),
        toArgb(pal.secondary, cfg.overlayDim, cfg.lightMode),
      ),
    )
  }

  // ---------------------------------------------------------------------------
  // Async Cover Image Loader (HTTP / HTTPS / file:// -> <= 256x256 top-down RGBA8)
  // ---------------------------------------------------------------------------

  private fun loadCoverRgba(uriString: String): DecodedRgbaImage? {
    return try {
      val bytes = when {
        uriString.startsWith("file://", ignoreCase = true) -> {
          val path = Uri.parse(uriString).path ?: return null
          val file = File(path)
          if (!file.isFile || file.length() <= 0L || file.length() > COVER_MAX_BYTES) return null
          file.readBytes()
        }
        uriString.startsWith("http://", ignoreCase = true) || uriString.startsWith("https://", ignoreCase = true) -> {
          fetchHttpBytes(uriString) ?: return null
        }
        else -> return null
      }
      decodeDownscaledRgba(bytes, COVER_MAX_DIM)
    } catch (_: Throwable) {
      null
    }
  }

  private fun fetchHttpBytes(urlString: String): ByteArray? {
    val conn = (URL(urlString).openConnection() as? HttpURLConnection) ?: return null
    try {
      conn.connectTimeout = CONNECT_TIMEOUT_MS
      conn.readTimeout = READ_TIMEOUT_MS
      conn.instanceFollowRedirects = true
      conn.requestMethod = "GET"
      val status = conn.responseCode
      if (status !in 200..299) return null
      val length = conn.contentLength
      if (length > COVER_MAX_BYTES) return null
      conn.inputStream.use { input ->
        val out = ByteArrayOutputStream(if (length in 1..COVER_MAX_BYTES) length else 32 * 1024)
        val buf = ByteArray(16 * 1024)
        var total = 0
        while (true) {
          val n = input.read(buf)
          if (n <= 0) break
          total += n
          if (total > COVER_MAX_BYTES) return null
          out.write(buf, 0, n)
        }
        return out.toByteArray()
      }
    } finally {
      conn.disconnect()
    }
  }

  private fun decodeDownscaledRgba(bytes: ByteArray, maxDim: Int): DecodedRgbaImage? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sampleSize = 1
    while (bounds.outWidth / (sampleSize * 2) >= maxDim && bounds.outHeight / (sampleSize * 2) >= maxDim) {
      sampleSize *= 2
    }
    val opts = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inPremultiplied = false
    }
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
    try {
      val w = decoded.width
      val h = decoded.height
      if (w <= maxDim && h <= maxDim) {
        return bitmapToRgba(decoded)
      }
      val scale = maxDim.toFloat() / max(w, h).toFloat()
      val targetW = max(1, (w * scale).roundToInt())
      val targetH = max(1, (h * scale).roundToInt())
      val scaled = Bitmap.createScaledBitmap(decoded, targetW, targetH, true)
      try {
        return bitmapToRgba(scaled)
      } finally {
        if (scaled !== decoded) scaled.recycle()
      }
    } finally {
      decoded.recycle()
    }
  }

  private fun bitmapToRgba(bitmap: Bitmap): DecodedRgbaImage {
    val w = bitmap.width
    val h = bitmap.height
    val pixels = IntArray(w * h)
    bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
    val rgba = ByteArray(w * h * 4)
    var out = 0
    for (argb in pixels) {
      rgba[out] = ((argb ushr 16) and 0xFF).toByte()
      rgba[out + 1] = ((argb ushr 8) and 0xFF).toByte()
      rgba[out + 2] = (argb and 0xFF).toByte()
      rgba[out + 3] = ((argb ushr 24) and 0xFF).toByte()
      out += 4
    }
    return DecodedRgbaImage(w, h, rgba)
  }

  // ---------------------------------------------------------------------------
  // Dedicated EGL14 + OpenGL ES 3.0 Render Thread
  // ---------------------------------------------------------------------------

  private class CompiledProgram(
    val program: Int,
    val audioLoc: Int,
    val prevLoc: Int,
    val historyLoc: Int,
    val coverLoc: Int,
  )

  private inner class GlRenderThread(
    private val surface: SurfaceTexture,
    initialWidth: Int,
    initialHeight: Int,
  ) : Thread("squirmy-visualizer-gl") {

    private val renderLock = Object()
    private var paused = false
    private var stopRequested = false
    private var dirtyFrame = true
    private var width = initialWidth
    private var height = initialHeight

    private var eglDisplay: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var eglContext: EGLContext = EGL14.EGL_NO_CONTEXT
    private var eglSurface: EGLSurface = EGL14.EGL_NO_SURFACE

    private var vaoId = 0
    private var vertShaderId = 0
    private var uboId = 0
    private var audioTexId = 0
    private var historyTexId = 0
    private var coverTexId = 0
    private var hasCover = false
    private var lastCoverSeq = -1L

    private val programs = HashMap<String, CompiledProgram>()
    private var pingTex0 = 0
    private var pingTex1 = 0
    private var pingFbo0 = 0
    private var pingFbo1 = 0
    private var pingWidth = 0
    private var pingHeight = 0
    private var pingIndex = 0
    private var lastMode: VisualizerMode? = null

    private val processor = VisualizerAudioProcessor()
    private val frame = VisualizerFrame()
    private val uniformArray = FloatArray(VisualizerConstants.UNIFORM_FLOAT_COUNT)
    private val uniformBuffer: ByteBuffer =
      ByteBuffer.allocateDirect(VisualizerConstants.UNIFORM_FLOAT_COUNT * 4).order(ByteOrder.nativeOrder())
    private val uniformFloats: FloatBuffer = uniformBuffer.asFloatBuffer()

    private val audioBytes = ByteArray(VisualizerConstants.WAVEFORM_SAMPLES * 4 * 4)
    private val audioBuffer: ByteBuffer = ByteBuffer.allocateDirect(audioBytes.size)
    private val historyBytes = ByteArray(VisualizerConstants.SPECTRUM_BINS * VisualizerConstants.HISTORY_ROWS * 4)
    private val historyBuffer: ByteBuffer = ByteBuffer.allocateDirect(historyBytes.size)
    private var historyAccumSec = 0f

    private var displayedPalette: VisualizerPalette? = null
    private var timeSec = 0f
    private var lastFrameNanos = 0L
    private var lastPowerCheckNanos = 0L
    private var cachedPowerSave = false
    private var cachedSystemReduced = false

    fun setPaused(value: Boolean) {
      synchronized(renderLock) {
        if (paused == value) return
        paused = value
        if (!value) {
          dirtyFrame = true
          renderLock.notifyAll()
        }
      }
    }

    fun onResize(newWidth: Int, newHeight: Int) {
      synchronized(renderLock) {
        width = newWidth
        height = newHeight
        dirtyFrame = true
        renderLock.notifyAll()
      }
    }

    fun markDirty() {
      synchronized(renderLock) {
        dirtyFrame = true
        renderLock.notifyAll()
      }
    }

    fun stopAndJoin() {
      synchronized(renderLock) {
        stopRequested = true
        renderLock.notifyAll()
      }
      if (currentThread() !== this) {
        try {
          join(500L)
        } catch (_: InterruptedException) {
          currentThread().interrupt()
        }
      }
    }

    override fun run() {
      if (!initEglAndGl()) {
        releaseAll()
        onEs3Unavailable()
        return
      }
      try {
        currentCoverImageForInit()?.let {
          uploadCoverTexture(it.image)
          lastCoverSeq = it.generation
        }
        renderLoop()
      } catch (_: Throwable) {
        onEs3Unavailable()
      } finally {
        releaseAll()
      }
    }

    private fun renderLoop() {
      while (true) {
        val w: Int
        val h: Int
        synchronized(renderLock) {
          while (!stopRequested && paused) {
            lastFrameNanos = 0L
            try {
              renderLock.wait()
            } catch (_: InterruptedException) {
              return
            }
          }
          if (stopRequested) return
          w = width
          h = height
          dirtyFrame = false
        }

        if (w <= 0 || h <= 0) {
          synchronized(renderLock) {
            if (!stopRequested && !dirtyFrame) {
              try {
                renderLock.wait(16L)
              } catch (_: InterruptedException) {
                return
              }
            }
          }
          continue
        }

        val frameStartNanos = System.nanoTime()
        if (lastPowerCheckNanos == 0L || frameStartNanos - lastPowerCheckNanos >= POWER_CHECK_INTERVAL_NS) {
          cachedPowerSave = isPowerSaveMode()
          cachedSystemReduced = isSystemReducedMotion()
          lastPowerCheckNanos = frameStartNanos
        }

        val dtSec = if (lastFrameNanos == 0L) {
          1f / 60f
        } else {
          ((frameStartNanos - lastFrameNanos) / 1e9).toFloat().coerceIn(1f / 240f, 0.1f)
        }
        lastFrameNanos = frameStartNanos

        val cfg = snapshotConfig()
        consumeCoverUpdate(lastCoverSeq)?.let { update ->
          uploadCoverTexture(update.image)
          lastCoverSeq = update.generation
        }

        val effectiveReduced = cfg.reducedMotion || cachedSystemReduced
        val quality = if (cachedPowerSave) 0.75f else 1.0f
        timeSec += dtSec * if (cfg.playing) 1f else 0.35f

        val nowMs = System.currentTimeMillis()
        val currentPositionMs = if (cfg.playing) {
          val anchor = if (cfg.positionAt > 0.0) cfg.positionAt else cfg.positionUpdatedMs.toDouble()
          val elapsed = if (anchor > 0.0) (nowMs.toDouble() - anchor).coerceAtLeast(0.0) else 0.0
          (cfg.positionMs + elapsed * cfg.playbackRate).coerceAtLeast(0.0)
        } else {
          cfg.positionMs.coerceAtLeast(0.0)
        }
        val beat = computeBeatState(currentPositionMs, cfg.beatInput)

        if (cfg.remote) {
          val serverNowMs = nowMs.toDouble() + cfg.serverOffsetMs
          val live = RemoteVisualizerBus.sample(serverNowMs, dtSec, frame, nowMs)
          if (!live) {
            processor.synthesize(frame, timeSec, beat, cfg.playing, dtSec)
          }
        } else if (cfg.playing) {
          val snap = Spectrum.richSnapshot(frameStartNanos)
          if (snap != null) {
            processor.updateFromSnapshot(snap, dtSec, frame)
          } else {
            processor.synthesize(frame, timeSec, beat, true, dtSec)
          }
        } else {
          processor.synthesize(frame, timeSec, beat, false, dtSec)
        }

        val smoothPalette = stepPalette(cfg.palette, dtSec)

        if (lastMode != cfg.mode) {
          if (cfg.mode.usesFeedback) clearPingPong()
          lastMode = cfg.mode
        }

        uploadAudioTexture()
        if (cfg.mode.usesHistory) {
          pushHistoryRow(dtSec, cfg.playing)
        }
        uploadUniforms(w, h, cfg, effectiveReduced, quality, dtSec, beat, smoothPalette)

        GLES30.glBindVertexArray(vaoId)
        if (cfg.mode.usesFeedback) {
          val fboScale = if (cachedPowerSave) 0.75f else 1f
          val targetW = max(1, min(1920, (w * fboScale).roundToInt()))
          val targetH = max(1, min(1080, (h * fboScale).roundToInt()))
          if (ensurePingPong(targetW, targetH)) {
            val readTex = if (pingIndex == 0) pingTex0 else pingTex1
            val writeFbo = if (pingIndex == 0) pingFbo1 else pingFbo0
            val writeTex = if (pingIndex == 0) pingTex1 else pingTex0
            val passKey = if (cfg.mode == VisualizerMode.FEEDBACK_WARP) "feedbackWarpPass" else "studioScopePass"
            val displayKey = if (cfg.mode == VisualizerMode.FEEDBACK_WARP) "feedbackWarpDisplay" else "studioScopeDisplay"

            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, writeFbo)
            GLES30.glViewport(0, 0, pingWidth, pingHeight)
            drawShader(passKey, readTex)

            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
            GLES30.glViewport(0, 0, w, h)
            drawShader(displayKey, writeTex)
            pingIndex = 1 - pingIndex
          } else {
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
            GLES30.glViewport(0, 0, w, h)
            drawShader("liquidAura", coverTexId)
          }
        } else {
          GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
          GLES30.glViewport(0, 0, w, h)
          drawShader(singlePassKey(cfg.mode), coverTexId)
        }
        GLES30.glBindVertexArray(0)

        if (!EGL14.eglSwapBuffers(eglDisplay, eglSurface)) {
          val err = EGL14.eglGetError()
          if (err == EGL14.EGL_CONTEXT_LOST) return
        }

        val targetFrameNs = when {
          !cfg.playing || effectiveReduced -> FRAME_NS_PAUSED
          cachedPowerSave || cfg.ambient -> FRAME_NS_30FPS
          else -> 0L
        }
        if (targetFrameNs > 0L) {
          val remainingNs = targetFrameNs - (System.nanoTime() - frameStartNanos)
          if (remainingNs > 500_000L) {
            synchronized(renderLock) {
              if (!stopRequested && !paused && !dirtyFrame) {
                try {
                  renderLock.wait(remainingNs / 1_000_000L, (remainingNs % 1_000_000L).toInt())
                } catch (_: InterruptedException) {
                  return
                }
              }
            }
          }
        }
      }
    }

    private fun initEglAndGl(): Boolean {
      eglDisplay = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
      if (eglDisplay == EGL14.EGL_NO_DISPLAY) return false
      val version = IntArray(2)
      if (!EGL14.eglInitialize(eglDisplay, version, 0, version, 1)) return false

      val config = chooseEglConfig(withAlpha = true) ?: chooseEglConfig(withAlpha = false) ?: return false
      val ctxAttribs = intArrayOf(
        EGL14.EGL_CONTEXT_CLIENT_VERSION, 3,
        EGL14.EGL_NONE,
      )
      eglContext = EGL14.eglCreateContext(eglDisplay, config, EGL14.EGL_NO_CONTEXT, ctxAttribs, 0)
      if (eglContext == EGL14.EGL_NO_CONTEXT || EGL14.eglGetError() != EGL14.EGL_SUCCESS) {
        return false
      }

      eglSurface = EGL14.eglCreateWindowSurface(eglDisplay, config, surface, intArrayOf(EGL14.EGL_NONE), 0)
      if (eglSurface == EGL14.EGL_NO_SURFACE || EGL14.eglGetError() != EGL14.EGL_SUCCESS) {
        return false
      }

      if (!EGL14.eglMakeCurrent(eglDisplay, eglSurface, eglSurface, eglContext)) {
        return false
      }

      // Confirm the driver actually delivered OpenGL ES 3.0+ before compiling ES 3.00 shaders.
      val major = IntArray(1)
      GLES30.glGetIntegerv(GLES30.GL_MAJOR_VERSION, major, 0)
      val glVersionStr = GLES30.glGetString(GLES30.GL_VERSION) ?: ""
      if (major[0] < 3 && !glVersionStr.contains("OpenGL ES 3.")) {
        return false
      }

      EGL14.eglSwapInterval(eglDisplay, 1)
      GLES30.glDisable(GLES30.GL_DEPTH_TEST)
      GLES30.glDisable(GLES30.GL_STENCIL_TEST)
      GLES30.glDisable(GLES30.GL_CULL_FACE)
      GLES30.glDisable(GLES30.GL_BLEND)
      GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1)

      val vao = IntArray(1)
      GLES30.glGenVertexArrays(1, vao, 0)
      vaoId = vao[0]
      if (vaoId == 0) return false

      vertShaderId = compileShader(GLES30.GL_VERTEX_SHADER, VisualizerShaders.vertexES300)
      if (vertShaderId == 0) return false

      val buf = IntArray(1)
      GLES30.glGenBuffers(1, buf, 0)
      uboId = buf[0]
      if (uboId == 0) return false
      GLES30.glBindBuffer(GLES30.GL_UNIFORM_BUFFER, uboId)
      GLES30.glBufferData(
        GLES30.GL_UNIFORM_BUFFER,
        VisualizerConstants.UNIFORM_FLOAT_COUNT * 4,
        null,
        GLES30.GL_DYNAMIC_DRAW,
      )
      GLES30.glBindBufferBase(GLES30.GL_UNIFORM_BUFFER, 0, uboId)
      GLES30.glBindBuffer(GLES30.GL_UNIFORM_BUFFER, 0)

      val tex = IntArray(3)
      GLES30.glGenTextures(3, tex, 0)
      audioTexId = tex[0]
      historyTexId = tex[1]
      coverTexId = tex[2]
      if (audioTexId == 0 || historyTexId == 0 || coverTexId == 0) return false

      configureTexture(audioTexId)
      audioBuffer.clear()
      audioBuffer.put(audioBytes)
      audioBuffer.position(0)
      GLES30.glTexImage2D(
        GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8,
        VisualizerConstants.WAVEFORM_SAMPLES, 4, 0,
        GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, audioBuffer,
      )

      configureTexture(historyTexId)
      historyBuffer.clear()
      historyBuffer.put(historyBytes)
      historyBuffer.position(0)
      GLES30.glTexImage2D(
        GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8,
        VisualizerConstants.SPECTRUM_BINS, VisualizerConstants.HISTORY_ROWS, 0,
        GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, historyBuffer,
      )

      configureTexture(coverTexId)
      uploadCoverTexture(null)

      // Pre-verify default fragment shader compiles cleanly so fallback triggers immediately on bad drivers.
      return getOrCompileProgram("liquidAura") != null
    }

    private fun chooseEglConfig(withAlpha: Boolean): EGLConfig? {
      val attribs = intArrayOf(
        EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
        EGL14.EGL_RED_SIZE, 8,
        EGL14.EGL_GREEN_SIZE, 8,
        EGL14.EGL_BLUE_SIZE, 8,
        EGL14.EGL_ALPHA_SIZE, if (withAlpha) 8 else 0,
        EGL14.EGL_DEPTH_SIZE, 0,
        EGL14.EGL_STENCIL_SIZE, 0,
        EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
        EGL14.EGL_NONE,
      )
      val configs = arrayOfNulls<EGLConfig>(1)
      val numConfigs = IntArray(1)
      if (!EGL14.eglChooseConfig(eglDisplay, attribs, 0, configs, 0, 1, numConfigs, 0)) {
        return null
      }
      return if (numConfigs[0] > 0) configs[0] else null
    }

    private fun configureTexture(texId: Int) {
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texId)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_LINEAR)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
    }

    private fun compileShader(type: Int, source: String): Int {
      val shader = GLES30.glCreateShader(type)
      if (shader == 0) return 0
      GLES30.glShaderSource(shader, source)
      GLES30.glCompileShader(shader)
      val status = IntArray(1)
      GLES30.glGetShaderiv(shader, GLES30.GL_COMPILE_STATUS, status, 0)
      if (status[0] == 0) {
        GLES30.glDeleteShader(shader)
        return 0
      }
      return shader
    }

    private fun getOrCompileProgram(key: String): CompiledProgram? {
      programs[key]?.let { return it }
      val fragSource = shaderSourceForKey(key) ?: return null
      val fragId = compileShader(GLES30.GL_FRAGMENT_SHADER, fragSource)
      if (fragId == 0) return null

      val program = GLES30.glCreateProgram()
      if (program == 0) {
        GLES30.glDeleteShader(fragId)
        return null
      }
      GLES30.glAttachShader(program, vertShaderId)
      GLES30.glAttachShader(program, fragId)
      GLES30.glLinkProgram(program)
      GLES30.glDeleteShader(fragId)

      val status = IntArray(1)
      GLES30.glGetProgramiv(program, GLES30.GL_LINK_STATUS, status, 0)
      if (status[0] == 0) {
        GLES30.glDeleteProgram(program)
        return null
      }

      val blockIndex = GLES30.glGetUniformBlockIndex(program, "Uniforms")
      if (blockIndex != GLES30.GL_INVALID_INDEX) {
        GLES30.glUniformBlockBinding(program, blockIndex, 0)
      }

      val compiled = CompiledProgram(
        program = program,
        audioLoc = GLES30.glGetUniformLocation(program, "uAudioTex"),
        prevLoc = GLES30.glGetUniformLocation(program, "uPrevTex"),
        historyLoc = GLES30.glGetUniformLocation(program, "uHistoryTex"),
        coverLoc = GLES30.glGetUniformLocation(program, "uCoverTex"),
      )
      programs[key] = compiled
      return compiled
    }

    private fun drawShader(key: String, prevTexId: Int) {
      val compiled = getOrCompileProgram(key) ?: getOrCompileProgram("liquidAura") ?: return
      GLES30.glUseProgram(compiled.program)

      GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, audioTexId)
      if (compiled.audioLoc >= 0) GLES30.glUniform1i(compiled.audioLoc, 0)

      GLES30.glActiveTexture(GLES30.GL_TEXTURE1)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, if (prevTexId != 0) prevTexId else coverTexId)
      if (compiled.prevLoc >= 0) GLES30.glUniform1i(compiled.prevLoc, 1)

      GLES30.glActiveTexture(GLES30.GL_TEXTURE2)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, historyTexId)
      if (compiled.historyLoc >= 0) GLES30.glUniform1i(compiled.historyLoc, 2)

      GLES30.glActiveTexture(GLES30.GL_TEXTURE3)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, coverTexId)
      if (compiled.coverLoc >= 0) GLES30.glUniform1i(compiled.coverLoc, 3)

      GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    }

    private fun ensurePingPong(targetW: Int, targetH: Int): Boolean {
      if (pingTex0 != 0 && pingWidth == targetW && pingHeight == targetH) return true
      deletePingPong()

      val textures = IntArray(2)
      val fbos = IntArray(2)
      GLES30.glGenTextures(2, textures, 0)
      GLES30.glGenFramebuffers(2, fbos, 0)

      var complete = true
      for (i in 0..1) {
        configureTexture(textures[i])
        GLES30.glTexImage2D(
          GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8,
          targetW, targetH, 0,
          GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, null,
        )
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbos[i])
        GLES30.glFramebufferTexture2D(
          GLES30.GL_FRAMEBUFFER,
          GLES30.GL_COLOR_ATTACHMENT0,
          GLES30.GL_TEXTURE_2D,
          textures[i],
          0,
        )
        if (GLES30.glCheckFramebufferStatus(GLES30.GL_FRAMEBUFFER) != GLES30.GL_FRAMEBUFFER_COMPLETE) {
          complete = false
        }
        GLES30.glClearColor(0f, 0f, 0f, 1f)
        GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
      }
      GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)

      pingTex0 = textures[0]
      pingTex1 = textures[1]
      pingFbo0 = fbos[0]
      pingFbo1 = fbos[1]
      if (!complete) {
        deletePingPong()
        return false
      }
      pingWidth = targetW
      pingHeight = targetH
      pingIndex = 0
      return true
    }

    private fun clearPingPong() {
      if (pingFbo0 == 0 || pingFbo1 == 0) return
      GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, pingFbo0)
      GLES30.glClearColor(0f, 0f, 0f, 1f)
      GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
      GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, pingFbo1)
      GLES30.glClearColor(0f, 0f, 0f, 1f)
      GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
      GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
    }

    private fun deletePingPong() {
      if (pingTex0 != 0 || pingTex1 != 0) {
        GLES30.glDeleteTextures(2, intArrayOf(pingTex0, pingTex1), 0)
        pingTex0 = 0
        pingTex1 = 0
      }
      if (pingFbo0 != 0 || pingFbo1 != 0) {
        GLES30.glDeleteFramebuffers(2, intArrayOf(pingFbo0, pingFbo1), 0)
        pingFbo0 = 0
        pingFbo1 = 0
      }
      pingWidth = 0
      pingHeight = 0
    }

    private fun uploadCoverTexture(image: DecodedRgbaImage?) {
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, coverTexId)
      if (image == null || image.width <= 0 || image.height <= 0 || image.rgba.size < image.width * image.height * 4) {
        hasCover = false
        val pixel = ByteBuffer.allocateDirect(4).apply {
          put(16.toByte()); put(16.toByte()); put(20.toByte()); put(255.toByte())
          position(0)
        }
        GLES30.glTexImage2D(
          GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8,
          1, 1, 0,
          GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, pixel,
        )
        return
      }
      val byteCount = image.width * image.height * 4
      val buf = ByteBuffer.allocateDirect(byteCount)
      buf.put(image.rgba, 0, byteCount)
      buf.position(0)
      GLES30.glTexImage2D(
        GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8,
        image.width, image.height, 0,
        GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, buf,
      )
      hasCover = true
    }

    private fun uploadAudioTexture() {
      val width = VisualizerConstants.WAVEFORM_SAMPLES
      val bins = VisualizerConstants.SPECTRUM_BINS
      val data = audioBytes
      for (x in 0 until width) {
        val pos = (x.toFloat() / (width - 1)) * (bins - 1)
        val i0 = floor(pos).toInt()
        val i1 = min(bins - 1, i0 + 1)
        val frac = pos - i0

        val spec = frame.spectrum[i0] * (1f - frac) + frame.spectrum[i1] * frac
        val peak = frame.peaks[i0] * (1f - frac) + frame.peaks[i1] * frac
        val prev = frame.prevSpectrum[i0] * (1f - frac) + frame.prevSpectrum[i1] * frac
        val smooth = frame.smoothSpectrum[i0] * (1f - frac) + frame.smoothSpectrum[i1] * frac

        val r0 = x * 4
        data[r0] = toByte(spec)
        data[r0 + 1] = toByte(peak)
        data[r0 + 2] = 0
        data[r0 + 3] = 255.toByte()

        val r1 = (width + x) * 4
        data[r1] = toByte(frame.waveformL[x] * 0.5f + 0.5f)
        data[r1 + 1] = toByte(frame.waveformR[x] * 0.5f + 0.5f)
        data[r1 + 2] = 0
        data[r1 + 3] = 255.toByte()

        val r2 = (width * 2 + x) * 4
        data[r2] = toByte(prev)
        data[r2 + 1] = 0
        data[r2 + 2] = 0
        data[r2 + 3] = 255.toByte()

        val r3 = (width * 3 + x) * 4
        data[r3] = toByte(smooth)
        data[r3 + 1] = 0
        data[r3 + 2] = 0
        data[r3 + 3] = 255.toByte()
      }

      audioBuffer.clear()
      audioBuffer.put(data)
      audioBuffer.position(0)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, audioTexId)
      GLES30.glTexSubImage2D(
        GLES30.GL_TEXTURE_2D, 0, 0, 0,
        width, 4,
        GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, audioBuffer,
      )
    }

    private fun pushHistoryRow(dtSec: Float, playing: Boolean) {
      historyAccumSec += dtSec.coerceIn(0f, 0.1f) * if (playing) 1f else 0.25f
      val step = 1f / 32f
      if (historyAccumSec < step) return
      historyAccumSec %= step

      val bins = VisualizerConstants.SPECTRUM_BINS
      val rows = VisualizerConstants.HISTORY_ROWS
      val rowBytes = bins * 4
      System.arraycopy(historyBytes, 0, historyBytes, rowBytes, rowBytes * (rows - 1))
      for (x in 0 until bins) {
        val off = x * 4
        historyBytes[off] = toByte(frame.spectrum[x])
        historyBytes[off + 1] = toByte(frame.smoothSpectrum[x])
        historyBytes[off + 2] = 0
        historyBytes[off + 3] = 255.toByte()
      }

      historyBuffer.clear()
      historyBuffer.put(historyBytes)
      historyBuffer.position(0)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, historyTexId)
      GLES30.glTexSubImage2D(
        GLES30.GL_TEXTURE_2D, 0, 0, 0,
        bins, rows,
        GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, historyBuffer,
      )
    }

    private fun uploadUniforms(
      w: Int,
      h: Int,
      cfg: RenderConfig,
      effectiveReduced: Boolean,
      quality: Float,
      dtSec: Float,
      beat: VisualizerBeatState,
      palette: VisualizerPalette,
    ) {
      val u = uniformArray
      u[0] = w.toFloat()
      u[1] = h.toFloat()
      u[2] = dpr
      u[3] = w.toFloat() / max(h, 1).toFloat()

      u[4] = timeSec
      u[5] = dtSec
      u[6] = if (cfg.playing) 1f else 0f
      u[7] = if (effectiveReduced) 1f else 0f

      u[8] = frame.subBass
      u[9] = frame.bass
      u[10] = frame.mid
      u[11] = frame.high

      u[12] = frame.vocal
      u[13] = frame.energy
      u[14] = frame.onset
      u[15] = frame.centroid

      u[16] = frame.stereoWidth
      u[17] = frame.rmsL
      u[18] = frame.rmsR
      u[19] = cfg.overlayDim

      u[20] = beat.beatPhase
      u[21] = beat.beatPulse
      u[22] = beat.barPhase
      u[23] = beat.phraseIndex.toFloat()

      u[24] = beat.trackEnergy
      u[25] = beat.danceability
      u[26] = beat.sectionState.toFloat()
      u[27] = beat.keyIndex.toFloat()

      paletteToFloatArray(palette, u, 28)

      u[44] = if (hasCover) 1f else 0f
      u[45] = if (cfg.ambient) 1f else 0f
      u[46] = quality
      u[47] = if (cfg.lightMode) 1f else 0f

      uniformFloats.clear()
      uniformFloats.put(u)
      uniformBuffer.position(0)
      GLES30.glBindBuffer(GLES30.GL_UNIFORM_BUFFER, uboId)
      GLES30.glBufferSubData(GLES30.GL_UNIFORM_BUFFER, 0, VisualizerConstants.UNIFORM_FLOAT_COUNT * 4, uniformBuffer)
      GLES30.glBindBufferBase(GLES30.GL_UNIFORM_BUFFER, 0, uboId)
    }

    private fun stepPalette(target: VisualizerPalette, dtSec: Float): VisualizerPalette {
      val current = displayedPalette
      if (current == null) {
        displayedPalette = target
        return target
      }
      val k = 1f - exp(-dtSec * 6f)
      fun lerpColor(a: RgbColor, b: RgbColor) = RgbColor(
        a.r + (b.r - a.r) * k,
        a.g + (b.g - a.g) * k,
        a.b + (b.b - a.b) * k,
      )
      val next = VisualizerPalette(
        ground = lerpColor(current.ground, target.ground),
        primary = lerpColor(current.primary, target.primary),
        secondary = lerpColor(current.secondary, target.secondary),
        accent = lerpColor(current.accent, target.accent),
      )
      displayedPalette = next
      return next
    }

    private fun toByte(value: Float): Byte = (value * 255f).roundToInt().coerceIn(0, 255).toByte()

    private fun singlePassKey(mode: VisualizerMode): String = when (mode) {
      VisualizerMode.LIQUID_AURA -> "liquidAura"
      VisualizerMode.SONIC_RIDGE -> "sonicRidge"
      VisualizerMode.HARMONIC_CYMATICS -> "harmonicCymatics"
      VisualizerMode.COVER_STAGE -> "coverStage"
      else -> "liquidAura"
    }

    private fun shaderSourceForKey(key: String): String? = when (key) {
      "liquidAura" -> VisualizerShaders.liquidAuraES300
      "feedbackWarpPass" -> VisualizerShaders.feedbackWarpPassES300
      "feedbackWarpDisplay" -> VisualizerShaders.feedbackWarpDisplayES300
      "studioScopePass" -> VisualizerShaders.studioScopePassES300
      "studioScopeDisplay" -> VisualizerShaders.studioScopeDisplayES300
      "sonicRidge" -> VisualizerShaders.sonicRidgeES300
      "harmonicCymatics" -> VisualizerShaders.harmonicCymaticsES300
      "coverStage" -> VisualizerShaders.coverStageES300
      else -> null
    }

    private fun releaseAll() {
      if (eglDisplay != EGL14.EGL_NO_DISPLAY && eglContext != EGL14.EGL_NO_CONTEXT && eglSurface != EGL14.EGL_NO_SURFACE) {
        EGL14.eglMakeCurrent(eglDisplay, eglSurface, eglSurface, eglContext)
        for (compiled in programs.values) {
          GLES30.glDeleteProgram(compiled.program)
        }
        programs.clear()
        if (vertShaderId != 0) {
          GLES30.glDeleteShader(vertShaderId)
          vertShaderId = 0
        }
        deletePingPong()
        if (audioTexId != 0 || historyTexId != 0 || coverTexId != 0) {
          GLES30.glDeleteTextures(3, intArrayOf(audioTexId, historyTexId, coverTexId), 0)
          audioTexId = 0
          historyTexId = 0
          coverTexId = 0
        }
        if (uboId != 0) {
          GLES30.glDeleteBuffers(1, intArrayOf(uboId), 0)
          uboId = 0
        }
        if (vaoId != 0) {
          GLES30.glDeleteVertexArrays(1, intArrayOf(vaoId), 0)
          vaoId = 0
        }
      }
      if (eglDisplay != EGL14.EGL_NO_DISPLAY) {
        EGL14.eglMakeCurrent(eglDisplay, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
        if (eglSurface != EGL14.EGL_NO_SURFACE) {
          EGL14.eglDestroySurface(eglDisplay, eglSurface)
          eglSurface = EGL14.EGL_NO_SURFACE
        }
        if (eglContext != EGL14.EGL_NO_CONTEXT) {
          EGL14.eglDestroyContext(eglDisplay, eglContext)
          eglContext = EGL14.EGL_NO_CONTEXT
        }
        EGL14.eglTerminate(eglDisplay)
        eglDisplay = EGL14.EGL_NO_DISPLAY
      }
    }
  }
}
