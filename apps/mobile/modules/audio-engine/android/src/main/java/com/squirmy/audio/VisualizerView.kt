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

internal class VisualizerScene : Record {
  @Field val playing = false
  @Field val remote = false
  @Field val keepAwake = false
  @Field val sceneIndex = 0
  @Field val palette: List<Double> = emptyList()
  @Field val dim = 0.0
  @Field val anchorMs = 0.0
  @Field val positionMs = 0.0
  @Field val rate = 1.0
  @Field val energy = 0.5
  @Field val introEndMs = 0.0
  @Field val outroStartMs = 0.0
  @Field val bpm = 0.0
  @Field val beatOffsetMs = 0.0
  @Field val syncOffsetMs = 0.0

  fun uniforms(position: Double, motion: VisualizerMotion, frame: VisualizerFrame): FloatArray {
    val section = when {
      position < introEndMs -> 0f
      outroStartMs > 0 && position >= outroStartMs -> 2f
      else -> 1f
    }
    val u = FloatArray(288)
    u[2] = (position / 1000).toFloat()
    u[3] = dim.toFloat()
    if (palette.size == 12) {
      for (i in palette.indices) u[4 + i + i / 3] = palette[i].toFloat()
    } else {
      for (i in 4 until 20 step 4) {
        u[i] = 0.3f
        u[i + 1] = 0.4f
        u[i + 2] = 0.8f
      }
    }
    u[11] = motion.width
    u[15] = motion.beatPulse
    u[19] = motion.flowPhase
    // Liquid uses the beat-aware envelopes. The other scenes smooth raw levels with their trails.
    val liquid = sceneIndex == 0
    u[20] = if (liquid) motion.sub else frame.sub
    u[21] = if (liquid) motion.bass else frame.bass
    u[22] = if (liquid) motion.mid else frame.mid
    u[23] = if (liquid) motion.high else frame.high
    u[24] = if (liquid) motion.onset else frame.onset
    u[25] = if (liquid) motion.centroid else frame.centroid
    u[26] = if (liquid) motion.vocal else frame.vocal
    u[27] = energy.toFloat()
    u[28] = section
    u[29] = sceneIndex.toFloat()
    frame.bands.copyInto(u, destinationOffset = 32)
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
      val w = texture.width
      val h = texture.height
      worker.post {
        runCatching { gl.draw(state, time, w, h, moving) }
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
