package com.squirmy.nowplaying

import android.media.MediaRouter2
import android.os.Build
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Android's own output switcher (the panel listing the phone's speaker, Bluetooth headphones and
 * cast devices for this app's sound), the counterpart of iOS's AirPlay picker. Android 14 and later.
 */
class OutputSwitcherModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SquirmyOutputSwitcher")

    Function("isAvailable") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE }

    /** Shows the panel; false when this Android cannot. */
    AsyncFunction("show") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return@AsyncFunction false
      val context = appContext.reactContext ?: return@AsyncFunction false
      MediaRouter2.getInstance(context).showSystemOutputSwitcher()
    }.runOnQueue(Queues.MAIN)
  }
}
