package com.squirmy.nowplaying

import android.app.Activity
import android.util.Log
import androidx.activity.OnBackPressedCallback
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The system back gesture, for a full-screen surface that follows it (`PredictiveBackView`). */
class PredictiveBackModule : Module() {
  /** What the app last asked for, applied again when the activity comes back. */
  private var appTakesBack = true

  override fun definition() = ModuleDefinition {
    Name("SquirmyPredictiveBack")

    /**
     * Whether React Native's back handling (JS `BackHandler`, React Navigation) takes back at all.
     * React Native registers an always-enabled callback, so Android can never show its
     * back-to-home preview. The app turns it off where back would only leave it (Home, at its
     * root, with nothing open), and Android then animates the way out itself.
     */
    AsyncFunction("setAppTakesBack") { takes: Boolean ->
      appTakesBack = takes
      apply(appContext.currentActivity)
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground { apply(appContext.currentActivity) }

    View(PredictiveBackView::class) {
      Events("onBackStart", "onBackProgress", "onBackCancel", "onBackInvoke")
      Prop("enabled") { view: PredictiveBackView, enabled: Boolean? -> view.takesBack = enabled ?: false }
    }
  }

  private fun apply(activity: Activity?) {
    val callback = activity?.let(::reactBackCallback) ?: return
    callback.isEnabled = appTakesBack
  }

  /** `ReactActivity`'s private callback (kept through R8 by `consumer-rules.pro`); null, and back works as before, if React Native renames it. */
  private fun reactBackCallback(activity: Activity): OnBackPressedCallback? {
    var type: Class<*>? = activity.javaClass
    while (type != null) {
      try {
        val field = type.getDeclaredField("mBackPressedCallback")
        field.isAccessible = true
        return field.get(activity) as? OnBackPressedCallback
      } catch (_: NoSuchFieldException) {
        type = type.superclass
      } catch (error: Exception) {
        Log.w("SquirmyPredictiveBack", "Can't reach React Native's back callback", error)
        return null
      }
    }
    return null
  }
}
