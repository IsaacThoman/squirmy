package com.squirmy.audio

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.provider.Settings
import android.view.Choreographer
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Six capsules beside the song playing, dancing to it: low notes on the left, high on the
 * right (`PlayingBarsMotion`, as the web app's and the Apple apps'). They read what the decks'
 * sinks are handed (`Spectrum`) at the frame being heard. When the music plays where this
 * device cannot hear it (another device, the classic engine) they move to a beat of their own;
 * paused, they settle at uneven heights, and with animations off they stand still there.
 * Drawn on each frame while they move, with nothing from JavaScript; never while detached,
 * hidden or `covered` by Now Playing. Sized by its style (25 by 14 at `scale` 1); the bars
 * fill it. Hidden from TalkBack; the row says it plays.
 */
class PlayingBarsView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  companion object {
    /** A bar's width at `scale` 1, in dp. */
    const val BAR_WIDTH = 2.5f
  }

  var playing = false
    set(value) {
      if (field == value) return
      field = value
      if (scheduled) setObserving(moving())
      schedule()
    }

  /** Now Playing covers the screen: the bars hold still where they are until it moves away. */
  var covered = false
    set(value) {
      if (field == value) return
      field = value
      if (value) stopLoop() else schedule()
    }

  var color = 0xFF000000.toInt()
    set(value) {
      field = value
      paint.color = value
      invalidate()
    }

  var scale = 1.0
    set(value) {
      field = value
      invalidate()
    }

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = this@PlayingBarsView.color }
  private val rect = RectF()
  private val motion = PlayingBarsMotion()
  private var lastNanos = 0L
  private var scheduled = false
  private var observing = false
  private var animatorsOffLegacy = false
  private val frame = Choreographer.FrameCallback { nanos -> onFrame(nanos) }

  init {
    setWillNotDraw(false)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
  }

  /** The system's animations are off (the closest Android has to Reduce Motion). */
  private fun stillMotion(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) !ValueAnimator.areAnimatorsEnabled()
    else animatorsOffLegacy

  private fun moving() = playing && !stillMotion()

  private fun setObserving(active: Boolean) {
    if (observing == active) return
    observing = active
    if (active) Spectrum.addObserver() else Spectrum.removeObserver()
  }

  private fun stopLoop() {
    if (scheduled) {
      Choreographer.getInstance().removeFrameCallback(frame)
      scheduled = false
    }
    setObserving(false)
  }

  private fun schedule() {
    if (scheduled || covered || !isAttachedToWindow || !isShown) return
    scheduled = true
    setObserving(moving())
    lastNanos = 0L
    Choreographer.getInstance().postFrameCallback(frame)
  }

  private fun onFrame(nanos: Long) {
    scheduled = false
    if (covered || !isAttachedToWindow || !isShown) {
      setObserving(false)
      return
    }
    val seconds = if (lastNanos == 0L) 0.0 else (nanos - lastNanos) / 1e9
    lastNanos = nanos
    val isMoving = moving()
    val input = if (!isMoving) PlayingBarsMotion.Input.Rest else {
      val now = System.nanoTime()
      Spectrum.levels(now)?.let { PlayingBarsMotion.Input.Audio(it) } ?: PlayingBarsMotion.Input.Synthetic(now / 1e9)
    }
    val still = !motion.step(input, seconds)
    invalidate()
    if (!still) {
      scheduled = true
      setObserving(isMoving)
      Choreographer.getInstance().postFrameCallback(frame)
    } else {
      setObserving(false)
    }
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
    stopLoop()
    super.onDetachedFromWindow()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    if (isVisible) schedule() else stopLoop()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val bars = PlayingBarsMotion.BARS
    val width = (BAR_WIDTH * scale * resources.displayMetrics.density).toFloat().coerceAtMost(this.width / bars.toFloat())
    val pitch = (this.width - width) / (bars - 1)
    val height = this.height.toFloat()
    for (bar in 0 until bars) {
      val barHeight = width + (height - width) * motion.levels[bar]
      val left = bar * pitch
      val top = (height - barHeight) / 2
      rect.set(left, top, left + width, top + barHeight)
      canvas.drawRoundRect(rect, width / 2, width / 2, paint)
    }
  }
}
