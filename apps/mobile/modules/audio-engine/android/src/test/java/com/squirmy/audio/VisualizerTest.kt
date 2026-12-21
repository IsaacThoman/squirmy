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

  @Test fun uniformsCarryTheSame32PeaksAsTheRemote() {
    val local = VisualizerFrame().apply {
      bands[0] = 0.7f
      bands[1] = 0.2f
      bands[62] = 0.3f
      bands[63] = 0.9f
    }
    val scene = VisualizerScene()
    val u = scene.uniforms(2000.0, local)
    assertEquals(64, u.size)
    assertEquals(2f, u[2])
    assertEquals(0f, u[29])
    assertEquals(0.7f, u[32])
    assertEquals(0.9f, u[63])
    val remote = VisualizerFrame.remote(local.summary())!!
    assertTrue(u.contentEquals(scene.uniforms(2000.0, remote)))
  }

  @Test fun easeOnlyContinuousAudio() {
    val previous = FloatArray(64).apply { this[29] = 1f; this[26] = 1f; this[63] = 1f }
    val u = FloatArray(64) { 1f }.apply { this[2] = 0.05f; this[26] = 0f; this[63] = 0f }
    val raw = u.copyOf()
    smoothVisualizerAudio(u, previous)
    assertEquals(0.864665f, u[20], 0.00001f)
    assertEquals(0.659241f, u[26], 0.00001f)
    assertEquals(u[20], u[32])
    assertEquals(u[26], u[63])
    assertEquals(raw.slice(27..31), u.slice(27..31))
    for ((scene, dt) in listOf(1f to 0f, 1f to -0.1f, 1f to 0.3f, 2f to 0.05f, 0f to 0.05f)) {
      if (scene == 0f) previous[29] = 0f
      raw.copyInto(u)
      u[29] = scene
      u[2] = dt
      smoothVisualizerAudio(u, previous)
      assertEquals(1f, u[20])
    }
  }

  @Test fun visualizerMixFollowsBothDecksDuringACrossfade() {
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
