package com.squirmy.nowplaying

import android.app.Activity
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.Window
import android.view.WindowInsets
import java.util.WeakHashMap
import kotlin.math.abs

/**
 * Keeps the back gesture from pressing what is under the finger.
 *
 * With gesture navigation, a swipe in from either side of the screen is back, but Android hands
 * the app its first touches until it is sure (it takes the rest with a cancel). A row under the
 * finger showed itself pressed in the meantime, and a row that swipes sideways ("Play next") began
 * to slide. So a touch that starts in the system's back strip at either side is held back: it goes
 * to the app, from its first point, once it is plainly not back (it ends as a tap, turns into a
 * vertical scroll, or a moment passes), and never if Android takes it.
 */
internal object EdgeTouchGuard {
  private val installed = WeakHashMap<Activity, Unit>()

  fun install(activity: Activity) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    activity.runOnUiThread {
      if (installed.containsKey(activity) || activity.isFinishing) return@runOnUiThread
      installed[activity] = Unit
      val window = activity.window
      window.callback = HoldingEdgeTouches(window, window.callback)
    }
  }
}

private class HoldingEdgeTouches(
  private val window: Window,
  private val inner: Window.Callback
) : Window.Callback by inner {
  private val held = mutableListOf<MotionEvent>()
  private val handler = Handler(Looper.getMainLooper())
  private val slop = ViewConfiguration.get(window.context).scaledTouchSlop
  private val letThrough = Runnable { release() }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      drop()
      if (!inBackStrip(event)) return inner.dispatchTouchEvent(event)
      held += MotionEvent.obtain(event)
      handler.postDelayed(letThrough, HOLD_MS)
      return true
    }
    if (held.isEmpty()) return inner.dispatchTouchEvent(event)
    when (event.actionMasked) {
      // Android took it: back.
      MotionEvent.ACTION_CANCEL -> drop()
      MotionEvent.ACTION_MOVE -> {
        held += MotionEvent.obtain(event)
        val first = held.first()
        val dx = abs(event.rawX - first.rawX)
        val dy = abs(event.rawY - first.rawY)
        if (dy > slop && dy > dx) release()
      }
      // A tap at the edge, or another finger: the app's.
      else -> {
        held += MotionEvent.obtain(event)
        release()
      }
    }
    return true
  }

  private fun inBackStrip(event: MotionEvent): Boolean {
    val insets = window.decorView.rootWindowInsets ?: return false
    val strip = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      insets.getInsets(WindowInsets.Type.systemGestures())
    } else {
      @Suppress("DEPRECATION")
      insets.systemGestureInsets
    }
    val width = window.decorView.width
    return (strip.left > 0 && event.rawX < strip.left) || (strip.right > 0 && event.rawX > width - strip.right)
  }

  /** The held touch goes to the app as it happened, and the rest of it straight through. */
  private fun release() {
    handler.removeCallbacks(letThrough)
    val events = held.toList()
    held.clear()
    events.forEach {
      inner.dispatchTouchEvent(it)
      it.recycle()
    }
  }

  private fun drop() {
    handler.removeCallbacks(letThrough)
    held.forEach { it.recycle() }
    held.clear()
  }

  companion object {
    /** Long enough for Android to claim a swipe as back, short of a long press (400 ms). */
    const val HOLD_MS = 250L
  }
}
