package com.squirmy.nowplaying

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.Build
import android.provider.Settings
import android.view.Choreographer
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Now Playing's scrubber on Android, drawn as Material 3 Expressive's wavy progress: the part
 * played is a wave that moves while the song plays and flattens when it stops, then the handle
 * (a short vertical bar), a gap, the flat track still to come and the stop dot at its end.
 *
 * Given a `clock` it keeps time by itself on each frame, so nothing in JavaScript runs as the
 * song plays; `held` (from the UI thread, while a finger drags or until React has a seek) is
 * shown in its place. It takes no touches and is hidden from TalkBack: the view around it owns both.
 */
class WavyBarView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val density = resources.displayMetrics.density

  var value = 0.0
    set(next) { field = next; invalidate() }

  /** 0 to 1 while held; below 0 for none. */
  var held = -1.0
    set(next) { field = next; schedule() }

  /** A finger drags: the handle grows. */
  var active = false
    set(next) { if (field != next) { field = next; schedule() } }

  /** The song plays: the played part waves. */
  var playing = false
    set(next) { if (field != next) { field = next; schedule() } }

  /** Nothing can see the bar: it holds still. */
  var running = true
    set(next) { if (field != next) { field = next; schedule() } }

  /** Draws the handle, the gap around it and the stop dot; without, a plain line (the mini-player's). */
  var handle = true
    set(next) { field = next; invalidate() }

  /** The line's thickness in dp. */
  var thickness = 4f
    set(next) { field = next; activePaint.strokeWidth = next * density; trackPaint.strokeWidth = next * density; invalidate() }

  var clock: Clock? = null
    set(next) { field = next; schedule() }

  var tint = 0xFF6750A4.toInt()
    set(next) { field = next; activePaint.color = next; dotPaint.color = next; invalidate() }

  var trackTint = 0xFFE8DEF8.toInt()
    set(next) { field = next; trackPaint.color = next; invalidate() }

  data class Clock(val positionMs: Double, val at: Double, val rate: Double, val durationMs: Double)

  private val stroke get() = thickness * density
  private val activePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE; strokeWidth = stroke; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND; color = tint
  }
  private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE; strokeWidth = stroke; strokeCap = Paint.Cap.ROUND; color = trackTint
  }
  private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = tint }
  private val path = Path()
  private val rect = RectF()

  /** The wave's height now, 0 to 1, eased towards 1 while playing and 0 otherwise. */
  private var amplitude = 0f
  /** The handle's growth while dragged, 0 to 1. */
  private var grip = 0f
  private var phase = 0.0
  private var lastNanos = 0L
  private var scheduled = false
  private var animatorsOffLegacy = false
  private val frame = Choreographer.FrameCallback { nanos -> onFrame(nanos) }

  init {
    setWillNotDraw(false)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
  }

  private fun stillMotion(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) !ValueAnimator.areAnimatorsEnabled()
    else animatorsOffLegacy

  private fun waves() = playing && running && held < 0 && !stillMotion()
  private fun ticking() = running && held < 0 && (clock?.rate ?: 0.0) > 0.0

  /** Moving on every frame: the wave, or the handle or wave easing between looks. */
  private fun needsFrames(): Boolean {
    val isWaving = waves()
    val targetAmplitude = if (isWaving) 1f else 0f
    val targetGrip = if (active) 1f else 0f
    return isWaving || abs(amplitude - targetAmplitude) > 0.001f || abs(grip - targetGrip) > 0.001f
  }

  /** A flat bar only needs drawing again when the clock has moved it a pixel. */
  private val tick = Runnable { tickScheduled = false; invalidate(); scheduleTick() }
  private var tickScheduled = false

  private fun scheduleTick() {
    if (tickScheduled || scheduled || !ticking() || !isAttachedToWindow || !isShown || width <= 0) return
    val c = clock ?: return
    if (c.durationMs <= 0) return
    val perPixel = c.durationMs / width / c.rate
    tickScheduled = true
    postDelayed(tick, perPixel.toLong().coerceIn(16L, 1000L))
  }

  private fun schedule() {
    invalidate()
    if (scheduled || !isAttachedToWindow || !isShown) return
    if (!needsFrames()) return scheduleTick()
    removeCallbacks(tick)
    tickScheduled = false
    scheduled = true
    lastNanos = 0L
    Choreographer.getInstance().postFrameCallback(frame)
  }

  private fun onFrame(nanos: Long) {
    scheduled = false
    if (!isAttachedToWindow || !isShown) return
    val seconds = if (lastNanos == 0L) 0.016 else min(0.05, (nanos - lastNanos) / 1e9)
    lastNanos = nanos
    val isWaving = waves()
    // Critically damped approach, about 250 ms for the wave to rise or settle.
    val ease = (1 - Math.exp(-seconds * 14)).toFloat()
    amplitude += ((if (isWaving) 1f else 0f) - amplitude) * ease
    grip += ((if (active) 1f else 0f) - grip) * (1 - Math.exp(-seconds * 24)).toFloat()
    if (isWaving) phase = (phase + seconds / WAVE_PERIOD_S) % 1.0
    invalidate()
    val targetAmplitude = if (isWaving) 1f else 0f
    val targetGrip = if (active) 1f else 0f
    if (isWaving || abs(amplitude - targetAmplitude) > 0.001f || abs(grip - targetGrip) > 0.001f) {
      scheduled = true
      Choreographer.getInstance().postFrameCallback(frame)
    } else {
      scheduleTick()
    }
  }

  /** Where the bar stands, 0 to 1. */
  private fun fraction(): Float {
    if (held >= 0) return held.toFloat().coerceIn(0f, 1f)
    val c = clock ?: return value.toFloat().coerceIn(0f, 1f)
    if (c.durationMs <= 0) return 0f
    val now = if (running) System.currentTimeMillis().toDouble() else c.at
    val position = c.positionMs + max(0.0, now - c.at) * c.rate
    return (min(position, c.durationMs) / c.durationMs).toFloat().coerceIn(0f, 1f)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      animatorsOffLegacy =
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }
    schedule()
  }

  override fun onDetachedFromWindow() {
    Choreographer.getInstance().removeFrameCallback(frame)
    removeCallbacks(tick)
    tickScheduled = false
    scheduled = false
    super.onDetachedFromWindow()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    if (isVisible) schedule()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return
    val save = canvas.save()
    if (layoutDirection == LAYOUT_DIRECTION_RTL) canvas.scale(-1f, 1f, w / 2f, h / 2f)
    val cy = h / 2f
    val stroke = activePaint.strokeWidth
    val half = stroke / 2f
    if (!handle) {
      val x = half + (w - stroke) * fraction()
      canvas.drawLine(half, cy, w - half, cy, trackPaint)
      if (fraction() > 0f) canvas.drawLine(half, cy, x, cy, activePaint)
      canvas.restoreToCount(save)
      return
    }
    val handleWidth = (4f + 2f * grip) * density
    val handleHeight = min(h, (18f + 10f * grip) * density)
    val gap = 4f * density
    val start = half
    val end = w - half
    val x = start + (end - start - handleWidth) * fraction() + handleWidth / 2f
    val amp = AMPLITUDE_DP * density * amplitude

    // The played part: a wave whose crests travel towards the handle while the song plays.
    val playedEnd = x - handleWidth / 2f - gap
    if (playedEnd > start) {
      path.reset()
      val wavelength = WAVELENGTH_DP * density
      val step = 2f * density
      var px = start
      path.moveTo(px, cy + waveY(px, wavelength, amp))
      while (px < playedEnd) {
        px = min(playedEnd, px + step)
        path.lineTo(px, cy + waveY(px, wavelength, amp))
      }
      canvas.drawPath(path, activePaint)
    } else if (fraction() > 0f) {
      canvas.drawPoint(start, cy, activePaint)
    }

    // The handle.
    rect.set(x - handleWidth / 2f, cy - handleHeight / 2f, x + handleWidth / 2f, cy + handleHeight / 2f)
    canvas.drawRoundRect(rect, handleWidth / 2f, handleWidth / 2f, dotPaint)

    // What is still to come, flat, and the stop dot at its end.
    val trackStart = x + handleWidth / 2f + gap
    if (trackStart < end) {
      canvas.drawLine(trackStart, cy, end, cy, trackPaint)
      if (end - trackStart > stroke * 2) canvas.drawCircle(end, cy, 2f * density, dotPaint)
    }
    canvas.restoreToCount(save)
  }

  private fun waveY(x: Float, wavelength: Float, amp: Float): Float {
    if (amp <= 0.01f) return 0f
    // The wave fades in over its first half wavelength, so it starts on the line.
    val lead = min(1f, x / (wavelength / 2f))
    return (sin(2 * PI * (x / wavelength - phase)).toFloat()) * amp * lead
  }

  companion object {
    /** Material 3 Expressive's wavy linear indicator (Compose's LinearProgressIndicatorTokens): 3 dp amplitude, 40 dp wavelength, 4 dp gap. */
    const val AMPLITUDE_DP = 3f
    const val WAVELENGTH_DP = 40f
    /** Seconds for a crest to travel one wavelength. */
    const val WAVE_PERIOD_S = 1.6
  }
}
