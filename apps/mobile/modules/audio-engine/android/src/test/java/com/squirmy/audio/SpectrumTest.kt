package com.squirmy.audio

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the playing bars hear, and how they move, as the Apple engine's `SpectrumTests`. */
class SpectrumTest {
  private val rate = 48_000

  private fun tone(frequency: Double, seconds: Double, level: Double = 1.0) =
    DoubleArray((rate * seconds).toInt()) { level * sin(2 * PI * frequency * it / rate) }

  /** The meter after `samples` were handed to it from 0 µs, its clock at `heardUs` and running. */
  private fun meter(samples: DoubleArray, heardUs: Long): SpectrumMeter {
    val meter = SpectrumMeter()
    meter.analyze(samples, samples.size, 0, rate)
    meter.setClock(heardUs, 0, 1f)
    return meter
  }

  @Test fun eachBandHearsItsOwnNotes() {
    for ((frequency, band) in listOf(70.0 to 0, 180.0 to 1, 400.0 to 2, 1_000.0 to 3, 3_000.0 to 4, 8_000.0 to 5)) {
      val levels = meter(tone(frequency, 1.0, 0.1), 500_000).levels(0)
      assertNotNull("$frequency Hz", levels)
      // Through the Hann window a sine sums to 3/32 of its amplitude squared: -30.3 dB at -20 dBFS.
      assertEquals("$frequency Hz", -30.3, levels!![band].toDouble(), 0.5)
      for (other in levels.indices) if (abs(other - band) > 1) {
        assertTrue("$frequency Hz in band $other", levels[other] < levels[band] - 40)
      }
    }
  }

  @Test fun followsTheClock() {
    val meter = meter(tone(70.0, 1.0) + tone(8_000.0, 1.0), 250_000)
    assertTrue(meter.levels(0)!!.let { it[0] > it[5] })
    // Running on, it hears the treble 0.4 s later, at the speed it plays.
    assertTrue(meter.levels(400_000_000)!!.let { it[0] > it[5] })
    meter.setClock(1_250_000, 0, 1f)
    assertTrue(meter.levels(0)!!.let { it[5] > it[0] })
    meter.setClock(250_000, 0, 2f)
    assertTrue(meter.levels(400_000_000)!!.let { it[5] > it[0] })
    // Stopped, it hears nothing; nor once the renderer has not asked for a while.
    meter.setClock(250_000, 0, 0f)
    assertNull(meter.levels(0))
    meter.setClock(250_000, 0, 1f)
    assertNull(meter.levels(600_000_000))
  }

  @Test fun hearsNothingBeforeItsFirstStepOrPastWhatItWasHanded() {
    assertNull(meter(tone(70.0, 1.0), 20_000).levels(0))
    assertNull(meter(tone(70.0, 1.0), 1_200_000).levels(0))
  }

  @Test fun aGapDropsWhatWasMeasuredAfterItAndAResetEverything() {
    val meter = SpectrumMeter()
    val bass = tone(70.0, 2.0)
    meter.analyze(bass, bass.size, 0, rate)
    val treble = tone(8_000.0, 1.0)
    meter.analyze(treble, treble.size, 1_000_000, rate)
    meter.setClock(1_500_000, 0, 1f)
    assertTrue(meter.levels(0)!!.let { it[5] > it[0] })
    meter.setClock(500_000, 0, 1f)
    assertTrue(meter.levels(0)!!.let { it[0] > it[5] })
    meter.reset()
    meter.setClock(500_000, 0, 1f)
    assertNull(meter.levels(0))
  }

  @Test fun hearsTheDecksMixedEachAtItsVolume() {
    val bass = meter(tone(70.0, 1.0), 500_000)
    val treble = meter(tone(8_000.0, 1.0), 500_000)
    Spectrum.meters.clear()
    Spectrum.meters.addAll(listOf(bass, treble))
    try {
      val both = Spectrum.levels(0)!!
      assertEquals(both[0], bass.levels(0)!![0], 0.01f)
      assertEquals(both[5], treble.levels(0)!![5], 0.01f)
      val full = treble.levels(0)!![5]
      treble.volume = 0.1f
      assertEquals(full - 20f, Spectrum.levels(0)!![5], 0.01f)
      bass.setClock(0, 0, 0f)
      treble.setClock(0, 0, 0f)
      assertNull(Spectrum.levels(0))
    } finally {
      Spectrum.meters.clear()
    }
  }

  // Motion, as the web app's tests.

  private fun run(motion: PlayingBarsMotion, levelsDb: FloatArray, seconds: Double): List<Float> {
    repeat((seconds * 60).toInt()) { motion.step(PlayingBarsMotion.Input.Audio(levelsDb), 1.0 / 60) }
    return motion.levels.map { (it * 100).roundToInt() / 100f }
  }

  @Test fun silenceIsDots() {
    assertEquals(List(6) { 0f }, run(PlayingBarsMotion(), FloatArray(6) { -140f }, 1.0))
  }

  @Test fun spansTheTwentyFourDecibelsBelowTheLoudestBandWhateverTheVolume() {
    val loud = floatArrayOf(-10f, -18f, -140f, -140f, -140f, -140f)
    assertEquals(listOf(1f, 0.63f, 0f), run(PlayingBarsMotion(), loud, 1.0).take(3))
    assertEquals(listOf(1f, 0.63f, 0f), run(PlayingBarsMotion(), FloatArray(6) { loud[it] - 30 }, 1.0).take(3))
  }

  @Test fun settlesToItsRestingHeightsAndStops() {
    val motion = PlayingBarsMotion()
    run(motion, FloatArray(6) { -10f }, 0.5)
    var moving = true
    repeat(120) { if (moving) moving = motion.step(PlayingBarsMotion.Input.Rest, 1.0 / 60) }
    assertFalse(moving)
    assertArrayEquals(PlayingBarsMotion.RESTING, motion.levels, 0f)
  }

  @Test fun makesUpABeatBetweenDotAndFullHeight() {
    val levels = PlayingBarsMotion.synthetic(12.3)
    assertEquals(6, levels.size)
    assertTrue(levels.all { it in 0f..1f })
  }

  @Test fun observerCounterTracksActiveViewsAndNeverGoesNegative() {
    Spectrum.activeObservers.set(0)
    try {
      Spectrum.removeObserver()
      assertEquals(0, Spectrum.activeObservers.get())
      Spectrum.addObserver()
      Spectrum.addObserver()
      assertEquals(2, Spectrum.activeObservers.get())
      Spectrum.removeObserver()
      assertEquals(1, Spectrum.activeObservers.get())
      Spectrum.removeObserver()
      assertEquals(0, Spectrum.activeObservers.get())
    } finally {
      Spectrum.activeObservers.set(0)
    }
  }
}
