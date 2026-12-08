package com.squirmy.nowplaying

import android.app.Activity
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The system back gesture, for a full-screen surface that follows it (`PredictiveBackView`). */
class PredictiveBackModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SquirmyPredictiveBack")

    /**
     * Back at the app's root: the app goes to the background, as Home does, rather than closing.
     * Closing the activity took React Native's surface and with it the player, so the music
     * stopped and its notification went; Android music apps keep playing when backed out of.
     */
    AsyncFunction("moveTaskToBack") {
      appContext.currentActivity?.moveTaskToBack(true)
      Unit
    }.runOnQueue(Queues.MAIN)

    OnCreate { appContext.currentActivity?.let(::guard) }
    OnActivityEntersForeground { appContext.currentActivity?.let(::guard) }

    View(PredictiveBackView::class) {
      Events("onBackStart", "onBackProgress", "onBackCancel", "onBackInvoke")
      Prop("enabled") { view: PredictiveBackView, enabled: Boolean? -> view.takesBack = enabled ?: false }
    }
  }

  private fun guard(activity: Activity) {
    KeyboardGuard.install(activity)
    EdgeTouchGuard.install(activity)
  }
}
