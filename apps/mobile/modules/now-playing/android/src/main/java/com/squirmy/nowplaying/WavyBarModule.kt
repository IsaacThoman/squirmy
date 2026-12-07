package com.squirmy.nowplaying

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.types.ColorCompat

/** As `Clock` in src/player/clock.ts. */
internal class ClockRecord : Record {
  @Field val positionMs: Double = 0.0
  @Field val at: Double = 0.0
  @Field val rate: Double = 0.0
  @Field val durationMs: Double = 0.0
}

/** Android's Now Playing scrubber (`WavyBarView`). */
class WavyBarModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SquirmyWavyBar")

    View(WavyBarView::class) {
      Prop("value") { view: WavyBarView, value: Double? -> view.value = value ?: 0.0 }
      Prop("held") { view: WavyBarView, held: Double? -> view.held = held ?: -1.0 }
      Prop("active") { view: WavyBarView, active: Boolean? -> view.active = active ?: false }
      Prop("playing") { view: WavyBarView, playing: Boolean? -> view.playing = playing ?: false }
      Prop("handle") { view: WavyBarView, handle: Boolean? -> view.handle = handle ?: true }
      Prop("thickness") { view: WavyBarView, thickness: Double? -> view.thickness = (thickness ?: 4.0).toFloat() }
      Prop("running") { view: WavyBarView, running: Boolean? -> view.running = running ?: true }
      Prop("clock") { view: WavyBarView, clock: ClockRecord? ->
        view.clock = clock?.let { WavyBarView.Clock(it.positionMs, it.at, it.rate, it.durationMs) }
      }
      Prop("tint") { view: WavyBarView, color: android.graphics.Color? -> color?.let(ColorCompat::toArgb)?.let { view.tint = it } }
      Prop("trackTint") { view: WavyBarView, color: android.graphics.Color? -> color?.let(ColorCompat::toArgb)?.let { view.trackTint = it } }
    }
  }
}
