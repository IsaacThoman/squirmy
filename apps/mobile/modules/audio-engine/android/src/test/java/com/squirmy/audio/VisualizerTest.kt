package com.squirmy.audio

import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VisualizerTest {
  @Test fun onlyTheDetailedObserverGetsTheHeardStereoFrame() {
    val meter = SpectrumMeter()
    val rate = 48_000
    val mono = DoubleArray(rate * 2) { i ->
      val frequency = if (i < rate) 70 else 8000
      0.005 * sin(2 * PI * frequency * i / rate)
    }
    val stereo = FloatArray(mono.size * 2) { if (it % 2 == 0) 2 * mono[it / 2].toFloat() else 0f }
    meter.analyze(mono, mono.size, 0, rate)
    meter.setClock(500_000, 0, 1f)
    assertNotNull(meter.levels(0))
    assertNull(meter.visualizerFrame(0))

    meter.analyze(mono, mono.size, 2_000_000, rate, stereo)
    meter.setClock(2_500_000, 0, 1f)
    val bass = meter.visualizerFrame(0)!!
    meter.setClock(3_500_000, 0, 1f)
    val treble = meter.visualizerFrame(0)!!
    assertTrue(bass.bass > bass.high)
    assertTrue(treble.high > treble.bass)
    assertTrue(treble.centroid > bass.centroid)
    assertTrue(treble.leftRms > 0f)
    assertEquals(0f, treble.rightRms, 0f)
    assertEquals(sqrt(0.5f), treble.width, 0.001f)
    assertEquals(64, treble.bands.size)
    assertEquals(40, treble.summary().size)
    val remote = VisualizerFrame.remote(treble.summary())!!
    assertEquals(remote.bands[60], remote.bands[61])
    assertEquals(treble.width, remote.width)
    assertNull(VisualizerFrame.remote(listOf(1.0)))
    assertNull(VisualizerFrame.remote(List(40) { Double.NaN }))
    meter.clearDetails()
    assertNull(meter.visualizerFrame(0))
    assertNotNull(meter.levels(0))
    meter.reset()
    assertNull(meter.levels(0))
  }

  @Test fun liquidMixFollowsBothDecksDuringACrossfade() {
    val bass = VisualizerFrame().apply { bands[12] = 1f; onset = 0.8f }
    val voice = VisualizerFrame().apply { bands[30] = 0.8f; centroid = 0.6f }
    val combined = VisualizerFrame()
    combined.mix(bass, 0.25f)
    combined.mix(voice, 0.75f)
    assertEquals(0.25f, combined.bass, 0.001f)
    assertEquals(0.6f, combined.vocal, 0.001f)
    assertEquals(0.2f, combined.onset, 0.001f)
    assertEquals(0.45f, combined.centroid, 0.001f)
  }

  @Test fun activityKeepsTheSixBarsIndependent() {
    val initial = Spectrum.activeObservers.get()
    Spectrum.addObserver()
    Spectrum.addVisualizer()
    Spectrum.addVisualizer()
    try {
      assertEquals(initial + 3, Spectrum.activeObservers.get())
      Spectrum.removeVisualizer()
      assertEquals(1, Spectrum.visualizerObservers.get())
      Spectrum.removeVisualizer()
      assertEquals(0, Spectrum.visualizerObservers.get())
      assertEquals(initial + 1, Spectrum.activeObservers.get())
    } finally {
      Spectrum.removeObserver()
    }
  }
}
