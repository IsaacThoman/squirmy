package com.squirmy.nowplaying

import android.content.Context
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Takes the system back gesture while `enabled`, ahead of React Native's own back handling, and
 * reports it as it happens: `onBackStart`, then `onBackProgress` with `progress` (0 to 1) and
 * `edge` (0 left, 1 right) as the finger moves, then `onBackInvoke` when it commits or
 * `onBackCancel` when it is let go. On Android 14 and later (predictive back) the progress
 * follows the finger; before, only `onBackInvoke` comes. Draws nothing.
 */
class PredictiveBackView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onBackStart by EventDispatcher()
  private val onBackProgress by EventDispatcher()
  private val onBackCancel by EventDispatcher()
  private val onBackInvoke by EventDispatcher()

  var takesBack = false
    set(next) {
      val was = field
      field = next
      // Registered again as it turns on, so it is asked before every other handler: a stack screen
      // beneath (react-native-screens takes back for pushed pages) never sees this gesture.
      if (next && !was && added) moveToFront()
      callback.isEnabled = next && isAttachedToWindow
    }

  private var added = false

  private val callback = object : OnBackPressedCallback(false) {
    override fun handleOnBackStarted(backEvent: BackEventCompat) {
      onBackStart(mapOf("progress" to backEvent.progress, "edge" to backEvent.swipeEdge))
    }

    override fun handleOnBackProgressed(backEvent: BackEventCompat) {
      onBackProgress(mapOf("progress" to backEvent.progress, "edge" to backEvent.swipeEdge))
    }

    override fun handleOnBackCancelled() {
      onBackCancel(mapOf<String, Any>())
    }

    override fun handleOnBackPressed() {
      onBackInvoke(mapOf<String, Any>())
    }
  }

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
  }

  private fun moveToFront() {
    val activity = appContext.currentActivity as? ComponentActivity ?: return
    callback.remove()
    activity.onBackPressedDispatcher.addCallback(callback)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val activity = appContext.currentActivity as? ComponentActivity ?: return
    if (!added) {
      // Added last, so it is asked first while enabled.
      activity.onBackPressedDispatcher.addCallback(callback)
      added = true
    }
    callback.isEnabled = takesBack
  }

  override fun onDetachedFromWindow() {
    callback.isEnabled = false
    callback.remove()
    added = false
    super.onDetachedFromWindow()
  }
}
