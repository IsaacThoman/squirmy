package com.squirmy.nowplaying

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The system back gesture, for a full-screen surface that follows it (`PredictiveBackView`). */
class PredictiveBackModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SquirmyPredictiveBack")

    View(PredictiveBackView::class) {
      Events("onBackStart", "onBackProgress", "onBackCancel", "onBackInvoke")
      Prop("enabled") { view: PredictiveBackView, enabled: Boolean? -> view.takesBack = enabled ?: false }
    }
  }
}
