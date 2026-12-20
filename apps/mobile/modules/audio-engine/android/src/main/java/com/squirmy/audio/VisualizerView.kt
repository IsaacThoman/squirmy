package com.squirmy.audio

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.SurfaceTexture
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import android.view.Choreographer
import android.view.TextureView
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.floor

internal class VisualizerScene : Record {
  @Field val playing = false
  @Field val remote = false
  @Field val keepAwake = false
  @Field val palette: List<Double> = emptyList()
  @Field val mode = 0
  @Field val dim = 0.0
  @Field val anchorMs = 0.0
  @Field val positionMs = 0.0
  @Field val rate = 1.0
  @Field val bpm = 0.0
  @Field val beatOffsetMs = 0.0
  @Field val energy = 0.5
  @Field val danceability = 0.5
  @Field val keyIndex = -1
  @Field val introEndMs = 0.0
  @Field val outroStartMs = 0.0

  fun uniforms(position: Double, dt: Float, frame: VisualizerFrame): FloatArray {
    val beats = if (bpm > 0) (position - beatOffsetMs) * bpm / 60_000 else -1.0
    val section = when {
      position < introEndMs -> 0f
      outroStartMs > 0 && position >= outroStartMs -> 2f
      else -> 1f
    }
    val u = floatArrayOf(
      0f, 0f, (position / 1000).toFloat(), dt, mode.toFloat(), dim.toFloat(), 0f, 0f,
      0.3f, 0.4f, 0.8f, 0f, 0.3f, 0.4f, 0.8f, 0f,
      0.3f, 0.4f, 0.8f, 0f, 0.3f, 0.4f, 0.8f, 0f,
      frame.sub, frame.bass, frame.mid, frame.high,
      frame.onset, frame.centroid, frame.width, frame.vocal,
      (beats - floor(beats)).toFloat(), beats.toFloat(), energy.toFloat(), danceability.toFloat(),
      section, keyIndex.toFloat(), frame.leftRms, frame.rightRms,
      frame.lufs, frame.peakDb, if (frame.studio) 1f else 0f, 0f
    )
    if (palette.size == 12) {
      for (i in palette.indices) u[8 + i + i / 3] = palette[i].toFloat()
    }
    u[11] = if (remote) 1f else 0f
    return u
  }
}

/** The UI thread supplies only the latest anchor and visible frame, never a backlog of work. */
internal class VisualizerView(context: Context, appContext: AppContext) : ExpoView(context, appContext),
  TextureView.SurfaceTextureListener, Choreographer.FrameCallback {
  override val shouldUseAndroidLayout = true
  private val texture = TextureView(context)
  private val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
  private var handler: Handler? = null
  private var renderer: VisualizerRenderer? = null
  private val busy = AtomicBoolean()
  private var ready = false
  private var scheduled = false
  private var observing = false
  private var scope = false
  private var last = 0L
  private var anchor = 0L
  private var dirty = false
  private var visible = false
  private var reduced = false
  private var checkedPower = 0L
  private var lowPower = false

  var scene = VisualizerScene()
    set(value) {
      field = value
      val age = if (value.anchorMs > 0) (System.currentTimeMillis() - value.anchorMs).coerceAtLeast(0.0) else 0.0
      anchor = System.nanoTime() - (age * 1e6).toLong()
      schedule()
    }

  var cover: ByteArray? = null
    set(value) {
      field = value
      schedule()
    }

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    texture.surfaceTextureListener = this
    addView(texture, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
  }

  override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
    val thread = HandlerThread("Squirmy visualizer").apply { start() }
    val gl = VisualizerRenderer()
    renderer = gl
    ready = false
    val worker = Handler(thread.looper)
    handler = worker
    worker.post {
      runCatching { gl.start(surface, context.assets) }
        .onFailure { failure(gl, it) }
        .onSuccess {
          post {
            if (renderer === gl) {
              ready = true
              schedule()
            }
          }
        }
    }
  }

  private fun failure(gl: VisualizerRenderer, error: Throwable) {
    Log.w("SquirmyAudioEngine", "Visualizer unavailable", error)
    post {
      if (renderer === gl) {
        ready = false
        stop()
      }
    }
  }

  override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = schedule()
  override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}

  override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
    stop()
    val worker = handler ?: return true
    val gl = renderer
    renderer = null
    handler = null
    // The GPU may still be presenting this frame. Release the window on its own queue.
    worker.post {
      gl?.close()
      surface.release()
      worker.looper.quitSafely()
    }
    return false
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    visible = isVisible
    if (isVisible) schedule() else stop()
  }

  override fun onDetachedFromWindow() {
    stop()
    super.onDetachedFromWindow()
  }

  private fun observe(active: Boolean) {
    val studio = active && scene.mode == 2
    if (scope != studio) {
      scope = studio
      Spectrum.studioObservers.addAndGet(if (studio) 1 else -1)
    }
    if (active == observing) return
    observing = active
    if (active) Spectrum.addVisualizer() else Spectrum.removeVisualizer()
  }

  private fun stop() {
    if (scheduled) Choreographer.getInstance().removeFrameCallback(this)
    scheduled = false
    keepScreenOn = false
    observe(false)
  }

  private fun schedule() {
    dirty = true
    reduced = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) !ValueAnimator.areAnimatorsEnabled()
    else Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    if (!ready || scheduled || !visible || renderer == null || !isAttachedToWindow) return
    scheduled = true
    Choreographer.getInstance().postFrameCallback(this)
  }

  override fun doFrame(nanos: Long) {
    scheduled = false
    if (!ready || !visible || !isShown || !isAttachedToWindow) return stop()
    val worker = handler ?: return stop()
    val gl = renderer ?: return stop()
    val state = scene
    val moving = state.playing && !reduced
    keepScreenOn = state.playing && state.keepAwake
    observe(moving && !state.remote)
    // Reading the power service may cross a process boundary.
    if (nanos - checkedPower >= 1_000_000_000L) {
      lowPower = power.isPowerSaveMode
      checkedPower = nanos
    }
    val due = !lowPower || nanos - last >= 32_000_000
    if ((dirty || due) && busy.compareAndSet(false, true)) {
      last = nanos
      dirty = false
      val time = anchor
      val rgba = cover
      val w = texture.width
      val h = texture.height
      worker.post {
        runCatching { gl.draw(state, time, rgba, w, h, moving) }
          .onFailure { failure(gl, it) }
        busy.set(false)
      }
    }
    if (moving || dirty) {
      scheduled = true
      Choreographer.getInstance().postFrameCallback(this)
    }
  }
}
