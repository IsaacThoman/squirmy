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

  @Test fun uniformsKeepAll64BandsAndOnlyPairThemForTheRemote() {
    val local = VisualizerFrame().apply {
      bands[0] = 0.7f
      bands[1] = 0.2f
      bands[62] = 0.3f
      bands[63] = 0.9f
    }
    val scene = VisualizerScene()
    val motion = VisualizerMotion().apply {
      sub = 0.4f
      width = 0.8f
      beatPulse = 0.5f
      flowPhase = 7f
    }
    val u = scene.uniforms(2000.0, motion, local)
    assertEquals(288, u.size)
    assertEquals(2f, u[2])
    assertEquals(motion.width, u[11])
    assertEquals(motion.beatPulse, u[15])
    assertEquals(motion.flowPhase, u[19])
    assertEquals(motion.sub, u[20])
    assertEquals(0f, u[29])
    assertEquals(0.7f, u[32])
    assertEquals(0.2f, u[33])
    assertEquals(0.3f, u[94])
    assertEquals(0.9f, u[95])
    val remote = VisualizerFrame.remote(local.summary())!!
    val remoteUniforms = scene.uniforms(2000.0, motion, remote)
    assertEquals(listOf(0.7f, 0.7f), remoteUniforms.slice(32..33))
    assertEquals(listOf(0.9f, 0.9f), remoteUniforms.slice(94..95))
  }

  @Test fun easeOnlyContinuousAudio() {
    val previous = FloatArray(288).apply { this[7] = 2f; this[29] = 1f; this[26] = 1f; this[95] = 1f }
    val u = FloatArray(288) { 1f }.apply { this[2] = 0.05f; this[26] = 0f; this[95] = 0f }
    val raw = u.copyOf()
    smoothVisualizerAudio(u, previous)
    assertEquals(0.864665f, u[20], 0.00001f)
    assertEquals(0.659241f, u[26], 0.00001f)
    assertEquals(2.054042f, u[7], 0.00001f)
    assertEquals(0.984496f, u[32], 0.00001f)
    assertEquals(0.555306f, u[95], 0.00001f)
    assertEquals(0.437799f, u[96], 0.00001f)
    assertEquals(0.111556f, u[160], 0.00001f)
    assertEquals(0.015256f, u[224], 0.00001f)
    assertEquals(raw.slice(27..31), u.slice(27..31))

    val next = raw.apply { this[2] = 0.1f; this[32] = 0f }
    smoothVisualizerAudio(next, u)
    assertEquals(0.041482f, next[224], 0.00001f)
  }

  @Test fun keepMotionButRefreshLevelsWhenRedrawnAtTheSamePosition() {
    val previous = FloatArray(288).apply { this[2] = 15f; this[7] = 4.25f; this[29] = 2f }
    val u = previous.copyOf().apply { this[3] = 1f; this[7] = 0f; this[32] = 0.7f }
    smoothVisualizerAudio(u, previous)
    assertEquals(previous[7], u[7])
    for (row in 0..3) assertEquals(0.7f, u[32 + 64 * row])
  }

  @Test fun seedEveryTrailOnFirstFrameLiquidSwitchAndSeek() {
    val cases = listOf(
      Triple(null, 1f, 0.05f), Triple(0f, 0f, 0.05f), Triple(1f, 2f, 0.05f),
      Triple(1f, 2f, 0f), Triple(0f, 0f, 0f), Triple(1f, 1f, -0.1f), Triple(1f, 1f, 0.3f)
    )
    for ((lastScene, scene, dt) in cases) {
      val previous = lastScene?.let { FloatArray(288).apply { this[7] = 2f; this[29] = it } }
      val u = FloatArray(288)
      u[29] = scene
      u[2] = dt
      u[20] = 1f
      for (i in 0 until 64) u[32 + i] = i / 64f
      smoothVisualizerAudio(u, previous)
      assertEquals(0f, u[7])
      assertEquals(1f, u[20])
      for (row in 1..3) {
        val start = 32 + row * 64
        assertEquals(u.slice(32..95), u.slice(start until start + 64))
      }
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

  @Test fun remoteEnvelopeInterpolatesFramesAtSubHopPositions() {
    val bytes = ByteArray(16 + 40 * 2)
    bytes[0] = 'S'.code.toByte()
    bytes[1] = 'V'.code.toByte()
    bytes[2] = 'I'.code.toByte()
    bytes[3] = 'S'.code.toByte()
    bytes[4] = 1
    bytes[5] = 20
    bytes[6] = 40
    // Frame 0: zero; Frame 1: full band 0 and onset.
    bytes[16 + 40] = 255.toByte()
    bytes[16 + 40 + 35] = 255.toByte()
    bytes[16 + 40 + 38] = 200.toByte()
    RemoteVisualizer.setEnvelope(bytes)
    RemoteVisualizer.setSync(null, null, null)
    try {
      val (pos, frame) = RemoteVisualizer.sample(System.nanoTime(), 10.0, 0.0)
      assertEquals(10.0, pos, 0.001)
      assertNotNull(frame)
      assertEquals(0.5f, frame!!.sub, 0.02f)
      assertEquals(0.5f, frame.onset, 0.02f)
      assertEquals(100f / 255f, frame.width, 0.02f)
    } finally {
      RemoteVisualizer.setEnvelope(null)
    }
  }
}
