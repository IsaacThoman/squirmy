package com.squirmy.nowplaying

import android.app.Activity
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import java.util.WeakHashMap

/**
 * Keeps the soft keyboard from showing without a field on screen to type into.
 *
 * When a focused text field lets go of focus in touch mode and nothing takes it (a React Native
 * `TextInput` blurring, its tab hidden), Android forgets the field in the app but never tells the
 * keyboard: the input method stays started on the field's editor. A key pressed afterwards
 * (a hardware keyboard, `adb shell input`) still reaches the keyboard, which shows itself over a
 * screen with no field, and the app can no longer hide it (`hideSoftInputFromWindow` needs the
 * field it forgot), so neither back nor leaving the screen did. A fresh launch, where no field was
 * ever focused, has no such keyboard.
 *
 * So the focus a text field leaves goes to a 1 px view at the start of the window that takes keys
 * and no text; the keyboard then restarts on it and has nothing to type into. And, in case a
 * keyboard still shows while the window's focus is not a text field on screen, it is hidden.
 */
internal object KeyboardGuard {
  private val installed = WeakHashMap<Activity, Unit>()

  fun install(activity: Activity) {
    activity.runOnUiThread {
      if (installed.containsKey(activity) || activity.isFinishing) return@runOnUiThread
      val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return@runOnUiThread
      installed[activity] = Unit
      val sink = View(activity).apply {
        isFocusable = true
        isFocusableInTouchMode = true
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) defaultFocusHighlightEnabled = false
      }
      content.addView(sink, 0, FrameLayout.LayoutParams(1, 1))
      val decor = activity.window.decorView
      decor.viewTreeObserver.addOnGlobalFocusChangeListener { old, new ->
        if (new == null && old != null && old.onCheckIsTextEditor() && sink.isAttachedToWindow) sink.requestFocus()
      }
      decor.viewTreeObserver.addOnGlobalLayoutListener(ViewTreeObserver.OnGlobalLayoutListener {
        hideOrphanedKeyboard(activity, sink)
      })
    }
  }

  private fun hideOrphanedKeyboard(activity: Activity, sink: View) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
    val decor = activity.window.decorView
    // A sheet, dialog or menu (their own windows) has the focus and its own fields: not this window's keyboard.
    if (!decor.hasWindowFocus()) return
    val insets = decor.rootWindowInsets ?: return
    if (!insets.isVisible(android.view.WindowInsets.Type.ime())) return
    val focused = activity.currentFocus
    if (focused != null && focused.onCheckIsTextEditor() && focused.isShown) return
    // A field on a screen that has gone (another tab in front) lets go first, so keys stop reaching it.
    if (focused != null && focused !== sink && focused.onCheckIsTextEditor()) focused.clearFocus()
    decor.windowInsetsController?.hide(android.view.WindowInsets.Type.ime())
  }
}
