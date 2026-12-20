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
    assertEquals(512, treble.stereo.size)
    assertEquals(64, treble.bands.size)
    assertEquals(40, treble.summary().size)
    val remote = VisualizerFrame.remote(treble.summary())!!
    assertEquals(remote.bands[60], remote.bands[61])
    assertEquals(treble.width, remote.width)
    assertTrue(remote.stereo.all { it == 0f })
    assertNull(VisualizerFrame.remote(listOf(1.0)))
    assertNull(VisualizerFrame.remote(List(40) { Double.NaN }))
    meter.clearDetails()
    assertNull(meter.visualizerFrame(0))
    assertNotNull(meter.levels(0))
    meter.reset()
    assertNull(meter.levels(0))
  }

  @Test fun studioMeterOnlyRunsWhenRequestedAndUsesBothChannelsAtEveryRate() {
    for (rate in listOf(44_100, 48_000, 96_000)) {
      val meter = SpectrumMeter()
      val mono = DoubleArray(rate) { 0.01 * sin(2 * PI * 997 * it / rate) }
      val samples = FloatArray(rate * 2) { mono[it / 2].toFloat() }
      meter.analyze(mono, rate, 0, rate, samples)
      meter.setClock(500_000, 0, 1f)
      assertTrue(!meter.visualizerFrame(0)!!.studio)
      Spectrum.studioObservers.incrementAndGet()
      try {
        meter.analyze(mono, rate, 1_000_000, rate, samples)
        meter.setClock(1_300_000, 0, 1f)
        assertTrue(!meter.visualizerFrame(0)!!.studio)
        meter.setClock(1_500_000, 0, 1f)
        val frame = meter.visualizerFrame(0)!!
        assertTrue(frame.studio)
        assertEquals(-40f, frame.lufs, 0.15f)
        assertEquals(-40f, frame.peakDb, 0.15f)
      } finally {
        Spectrum.studioObservers.decrementAndGet()
      }
      meter.analyze(mono, rate, 2_000_000, rate, samples)
      meter.setClock(2_500_000, 0, 1f)
      assertTrue(!meter.visualizerFrame(0)!!.studio)
    }
  }

  @Test fun studioSeesInterSamplePeaksAndForgetsOldMaterial() {
    val meter = StudioMeter(48_000)
    val frame = VisualizerFrame()
    // Samples at -43.01 dBFS, with -40 dBTP between them.
    repeat(48) {
      repeat(SpectrumMeter.HOP) { i ->
        val sample = 0.01f * sin(i * PI / 2 + PI / 4).toFloat()
        meter.append(sample, sample)
      }
      meter.read(frame)
    }
    assertEquals(-40f, frame.peakDb, 0.1f)
    repeat(48) {
      repeat(SpectrumMeter.HOP) { meter.append(0f, 0f) }
      meter.read(frame)
    }
    assertTrue(frame.lufs < -100)
    assertTrue(frame.peakDb < -100)
  }

  @Test fun scopeDoesNotAttributeOneDeckPeakToACrossfade() {
    val first = VisualizerFrame().apply { studio = true; peakDb = -4f; stereo[0] = 0.01f }
    val second = VisualizerFrame().apply { studio = true; peakDb = -2f; stereo[1] = 0.01f }
    val combined = VisualizerFrame()
    combined.mix(first, 0.6f)
    assertTrue(combined.studio)
    assertEquals(-4f, combined.peakDb)
    combined.mix(second, 0.8f)
    assertTrue(!combined.studio)
    assertEquals(0.006f, combined.stereo[0], 0.0001f)
    assertEquals(0.008f, combined.stereo[1], 0.0001f)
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

  @Test fun encodesStereoTraceAndScrollsTheSpectrumAtFifteenHz() {
    val input = VisualizerFrame()
    val texture = VisualizerTexture()
    input.bands[45] = 1f
    input.leftRms = 0.4f
    input.stereo[0] = 1f
    val scope = texture.update(input, 0.02f, 2)
    assertEquals(255.toByte(), scope[45 * 4 * 4])
    assertEquals(255.toByte(), scope[1024])
    assertEquals(128.toByte(), scope[1025])
    assertEquals(255.toByte(), scope[((191 + 2) * 256 + 191) * 4])
    val first = (2 * 256 + 45) * 4 + 2
    assertEquals(255.toByte(), texture.update(input, 0.02f, 3)[first])
    assertEquals(255.toByte(), texture.update(VisualizerFrame(), 0.02f, 3)[first])
    val ridge = texture.update(VisualizerFrame(), 0.05f, 3)
    assertEquals(0.toByte(), ridge[first])
    assertEquals(255.toByte(), ridge[first + 1024])
  }
}
