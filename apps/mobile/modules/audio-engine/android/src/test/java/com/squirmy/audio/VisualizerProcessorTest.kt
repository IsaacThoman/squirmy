package com.squirmy.audio

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VisualizerProcessorTest {
  private val sampleRate = 48_000

  @Test fun richObserverCounterTracksActiveWatchersAndNeverGoesNegative() {
    Spectrum.activeRichObservers.set(0)
    try {
      Spectrum.removeRichObserver()
      assertEquals(0, Spectrum.activeRichObservers.get())
      Spectrum.addRichObserver()
      Spectrum.addRichObserver()
      assertEquals(2, Spectrum.activeRichObservers.get())
      Spectrum.removeRichObserver()
      assertEquals(1, Spectrum.activeRichObservers.get())
      Spectrum.removeRichObserver()
      assertEquals(0, Spectrum.activeRichObservers.get())
    } finally {
      Spectrum.activeRichObservers.set(0)
    }
  }

  @Test fun spectrumMeterCaptures64BandsAndStereoWaveformsWithoutBreakingBasicLevels() {
    val frames = sampleRate // 1 second at 48 kHz
    val mono = DoubleArray(frames)
    val left = FloatArray(frames)
    val right = FloatArray(frames)
    // Stereo 440 Hz tone in quadrature (L = sin, R = cos) => wide stereo image, strong ~440 Hz bin.
    for (i in 0 until frames) {
      val angle = 2.0 * PI * 440.0 * i / sampleRate
      val l = (0.45 * sin(angle)).toFloat()
      val r = (0.45 * cos(angle)).toFloat()
      left[i] = l
      right[i] = r
      mono[i] = (l + r) * 0.5
    }

    val meter = SpectrumMeter()
    meter.analyzeRich(mono, left, right, frames, 0L, sampleRate)
    meter.setClock(500_000L, 0L, 1f)

    // Existing 6-band levels still work from the same FFT pass.
    val basic = meter.levels(0L)
    assertNotNull(basic)
    assertEquals(PlayingBarsMotion.BARS, basic!!.size)

    val snap = meter.richSnapshot(0L)
    assertNotNull(snap)
    assertEquals(SpectrumMeter.RICH_BINS, snap!!.bandsDb.size)
    assertEquals(SpectrumMeter.RICH_WAVEFORM_SAMPLES, snap.waveL.size)
    assertEquals(SpectrumMeter.RICH_WAVEFORM_SAMPLES, snap.waveR.size)

    // Peak bin should correspond to ~440 Hz in the 20 Hz..16 kHz log-spaced 64-bin scale.
    var peakBin = 0
    for (i in 1 until snap.bandsDb.size) {
      if (snap.bandsDb[i] > snap.bandsDb[peakBin]) peakBin = i
    }
    assertTrue("Expected 440 Hz peak near bin 29, got $peakBin", peakBin in 27..31)
    assertTrue("Expected non-trivial L RMS, got ${snap.rmsL}", snap.rmsL > 0.4f)
    assertTrue("Expected non-trivial R RMS, got ${snap.rmsR}", snap.rmsR > 0.4f)
    assertTrue("Expected wide quadrature stereo width, got ${snap.stereoWidth}", snap.stereoWidth > 0.6f)
    // Rising zero-crossing stabilization starts near a positive crossing on L.
    assertTrue("Expected stabilized L waveform start > 0, got ${snap.waveL[0]}", snap.waveL[0] > 0f)

    // Stopped or stale clock returns null.
    meter.setClock(500_000L, 0L, 0f)
    assertNull(meter.richSnapshot(0L))
    meter.setClock(500_000L, 0L, 1f)
    assertNull(meter.richSnapshot(600_000_000L))
  }

  @Test fun spectrumRichSnapshotSelectsHighestVolumeLiveMeter() {
    val frames = sampleRate / 2
    val monoLow = DoubleArray(frames) { 0.5 * sin(2.0 * PI * 80.0 * it / sampleRate) }
    val waveLow = FloatArray(frames) { monoLow[it].toFloat() }
    val monoHigh = DoubleArray(frames) { 0.5 * sin(2.0 * PI * 4000.0 * it / sampleRate) }
    val waveHigh = FloatArray(frames) { monoHigh[it].toFloat() }

    val lowMeter = SpectrumMeter().apply {
      volume = 0.3f
      analyzeRich(monoLow, waveLow, waveLow, frames, 0L, sampleRate)
      setClock(250_000L, 0L, 1f)
    }
    val highMeter = SpectrumMeter().apply {
      volume = 0.9f
      analyzeRich(monoHigh, waveHigh, waveHigh, frames, 0L, sampleRate)
      setClock(250_000L, 0L, 1f)
    }

    Spectrum.meters.clear()
    Spectrum.meters.addAll(listOf(lowMeter, highMeter))
    try {
      val chosen = Spectrum.richSnapshot(0L)
      assertNotNull(chosen)
      // High meter (volume 0.9, 4 kHz) must win over low meter (volume 0.3, 80 Hz).
      val lowRegion = chosen!!.bandsDb.slice(10..16).maxOrNull()!!
      val highRegion = chosen.bandsDb.slice(48..54).maxOrNull()!!
      assertTrue("Expected 4 kHz deck to win ($highRegion vs $lowRegion)", highRegion > lowRegion + 15f)

      // When the louder meter stops, falls back to the quieter live meter.
      highMeter.setClock(0L, 0L, 0f)
      val fallback = Spectrum.richSnapshot(0L)
      assertNotNull(fallback)
      val lowRegion2 = fallback!!.bandsDb.slice(10..16).maxOrNull()!!
      val highRegion2 = fallback.bandsDb.slice(48..54).maxOrNull()!!
      assertTrue("Expected 80 Hz deck when louder stops ($lowRegion2 vs $highRegion2)", lowRegion2 > highRegion2 + 15f)
    } finally {
      Spectrum.meters.clear()
    }
  }

  @Test fun audioProcessorExtractsBandsOnsetAndSynthesizesFallback() {
    val processor = VisualizerAudioProcessor()
    val frame = VisualizerFrame()
    val quiet = FloatArray(VisualizerConstants.SPECTRUM_BINS) { -85f }
    val zeros = FloatArray(VisualizerConstants.WAVEFORM_SAMPLES)
    repeat(6) {
      processor.updateFromSnapshot(
        RichSpectrumSnapshot(quiet, zeros, zeros, 0f, 0f, 0f),
        1f / 60f,
        frame,
      )
    }
    assertTrue("Quiet baseline should stay low, got ${frame.energy}", frame.energy < 0.1f)

    // Inject loud bass + vocal burst with stereo separation.
    val burst = FloatArray(VisualizerConstants.SPECTRUM_BINS) { i ->
      when {
        i in 10..23 -> -16f
        i in 26..48 -> -20f
        else -> -80f
      }
    }
    val waveL = FloatArray(VisualizerConstants.WAVEFORM_SAMPLES) { sin((it / 128.0) * PI * 4.0).toFloat() * 0.45f }
    val waveR = FloatArray(VisualizerConstants.WAVEFORM_SAMPLES) { cos((it / 128.0) * PI * 4.0).toFloat() * 0.45f }
    processor.updateFromSnapshot(
      RichSpectrumSnapshot(burst, waveL, waveR, 0.65f, 0.65f, 0.85f),
      1f / 60f,
      frame,
    )
    assertTrue("Expected bass > 0.25, got ${frame.bass}", frame.bass > 0.25f)
    assertTrue("Expected vocal > 0.20, got ${frame.vocal}", frame.vocal > 0.20f)
    assertTrue("Expected onset > 0.20, got ${frame.onset}", frame.onset > 0.20f)
    assertEquals(0.85f, frame.stereoWidth, 1e-4f)

    // TrackSonic beat-grid synthesis produces smooth musical fallback.
    val synthFrame = VisualizerFrame()
    val beat = computeBeatState(
      250.0,
      VisualizerBeatInput(bpm = 128.0, beatOffsetMs = 250.0, energy = 0.9, danceability = 0.85),
    )
    repeat(10) { i ->
      processor.synthesize(synthFrame, i * 0.016f, beat, playing = true, dtSec = 0.016f)
    }
    assertTrue(synthFrame.bass > 0.2f)
    assertTrue(synthFrame.energy > 0.2f)
    assertTrue(synthFrame.onset > 0.4f)
  }

  @Test fun telemetryCodecMatchesJsGoldenWireBytesBitForBit() {
    val spectrum = FloatArray(VisualizerConstants.SPECTRUM_BINS) { i -> i.toFloat() / (VisualizerConstants.SPECTRUM_BINS - 1) }
    val encoded = VisualizerTelemetry.encode(
      serverTimeMs = 1_766_260_000_123.5,
      playing = true,
      stereoValid = true,
      beatLocked = true,
      bass = 0.8f,
      mid = 0.5f,
      high = 0.3f,
      onset = 0.9f,
      rmsL = 0.65f,
      rmsR = 0.6f,
      spectrum = spectrum,
    )

    assertEquals(VisualizerConstants.TELEMETRY_FRAME_BYTES, encoded.size)
    assertEquals(VisualizerConstants.TELEMETRY_FRAME_MAGIC, encoded[0].toInt() and 0xFF)

    // Exact golden base64 generated by packages/visualizers/src/telemetry.ts.
    val expectedBase64 = "UQcAuFfM1LN5QsyATeammQIKEhoiKzM7Q0tTW2Nrc3uEjJScpKy0vMTM1d3l7fX9"
    val actualBase64 = VisualizerTelemetry.encodeBase64(encoded)
    assertEquals(expectedBase64, actualBase64)

    val decoded = VisualizerTelemetry.decodeBase64(expectedBase64)
    assertNotNull(decoded)
    assertEquals(1_766_260_000_123.5, decoded!!.serverTimeMs, 1e-4)
    assertTrue(decoded.playing)
    assertTrue(decoded.stereoValid)
    assertTrue(decoded.beatLocked)
    assertEquals(0.8f, decoded.bass, 0.01f)
    assertEquals(0.5f, decoded.mid, 0.01f)
    assertEquals(0.3f, decoded.high, 0.01f)
    assertEquals(0.9f, decoded.onset, 0.01f)
    assertEquals(0.65f, decoded.rmsL, 0.01f)
    assertEquals(0.6f, decoded.rmsR, 0.01f)
    assertEquals(VisualizerConstants.TELEMETRY_BANDS, decoded.bands.size)
    assertTrue(decoded.bands.first() < 0.05f)
    assertTrue(decoded.bands.last() > 0.95f)

    // Malformed payloads are cleanly rejected.
    assertNull(VisualizerTelemetry.decode(ByteArray(12)))
    val badMagic = encoded.copyOf().also { it[0] = 0x00 }
    assertNull(VisualizerTelemetry.decode(badMagic))
  }

  @Test fun remoteTelemetryBufferInterpolatesAndHandlesStaleFallback() {
    val buffer = RemoteTelemetryBuffer(delayMs = 100.0, staleMs = 650L)
    val f1 = VisualizerFrame().apply {
      bass = 0.2f
      rmsL = 0.2f
      rmsR = 0.2f
      stereoWidth = 0.4f
      spectrum.fill(0.2f)
    }
    val f2 = VisualizerFrame().apply {
      bass = 0.8f
      rmsL = 0.8f
      rmsR = 0.8f
      stereoWidth = 0.4f
      spectrum.fill(0.8f)
    }

    assertTrue(buffer.push(VisualizerTelemetry.encodeVisualizerFrame(f1, 10_000.0, playing = true), 10_020L))
    assertTrue(buffer.push(VisualizerTelemetry.encodeVisualizerFrame(f2, 10_040.0, playing = true), 10_060L))

    val out = VisualizerFrame()
    // Target time = 10120 - 100 = 10020 (exact midpoint between 10000 and 10040).
    assertTrue(buffer.sample(10_120.0, 1f / 60f, out, 10_120L))
    assertEquals(0.5f, out.bass, 0.05f)
    assertEquals(0.5f, out.spectrum[32], 0.05f)
    assertTrue("Expected phase-coherent waveform reconstruction", out.waveformL.any { it != 0f })

    // Past stale timeout (650 ms), returns false so renderer falls back to synthesis.
    assertFalse(buffer.sample(11_500.0, 1f / 60f, out, 11_500L))

    // RemoteVisualizerBus base64 push/sample works end-to-end.
    RemoteVisualizerBus.clear()
    try {
      val b64 = VisualizerTelemetry.encodeBase64(VisualizerTelemetry.encodeVisualizerFrame(f2, 20_000.0, playing = true))
      assertTrue(RemoteVisualizerBus.pushBase64(b64, 20_050L))
      assertTrue(RemoteVisualizerBus.sample(20_100.0, 1f / 60f, out, 20_100L))
      assertEquals(0.8f, out.bass, 0.02f)
    } finally {
      RemoteVisualizerBus.clear()
    }
  }

  @Test fun beatStateParsesCamelotKeysAndLocksBeatGrid() {
    assertEquals(0, parseKeyIndex("1A"))
    assertEquals(7, parseKeyIndex("8A"))
    assertEquals(11, parseKeyIndex("12A"))
    assertEquals(12, parseKeyIndex("1B"))
    assertEquals(19, parseKeyIndex("8B"))
    assertEquals(7, parseKeyIndex(null, "A minor"))
    assertEquals(19, parseKeyIndex(null, "C major"))
    assertEquals(10, parseKeyIndex(null, "F# minor"))
    assertEquals(7, parseKeyIndex(null, null))

    val input = VisualizerBeatInput(
      bpm = 120.0,
      beatOffsetMs = 250.0,
      energy = 0.82,
      danceability = 0.74,
      introEndMs = 10_000.0,
      outroStartMs = 180_000.0,
      camelot = "9B",
    )
    val downbeat = computeBeatState(250.0, input)
    assertTrue(downbeat.beatLocked)
    assertEquals(0f, downbeat.beatPhase, 1e-4f)
    assertEquals(1f, downbeat.beatPulse, 1e-3f)
    assertEquals(0, downbeat.sectionState)
    assertEquals(20, downbeat.keyIndex)

    val midBody = computeBeatState(250.0 + 500.0 * 22.5, input)
    assertEquals(0.5f, midBody.beatPhase, 1e-4f)
    assertEquals(0.625f, midBody.barPhase, 1e-4f)
    assertEquals(1, midBody.phraseIndex)
    assertEquals(1, midBody.sectionState)

    val outro = computeBeatState(185_000.0, input)
    assertEquals(2, outro.sectionState)

    // Explicit keyIndex prop overrides Camelot/key parsing cleanly.
    val explicitKey = computeBeatState(500.0, input.copy(keyIndex = 15))
    assertEquals(15, explicitKey.keyIndex)
  }

  @Test fun thumbHashDecodeAndPaletteExtractionMatchJsReference() {
    // Golden square opaque ThumbHash (crimson left, cyan right) produced by thumbhash.js.
    val decoded = decodeThumbHashRgba("4hYGbzRwinaHiIiHeIiHiId494iIj4gI")
    assertNotNull(decoded)
    assertEquals(32, decoded!!.width)
    assertEquals(32, decoded.height)
    assertEquals(32 * 32 * 4, decoded.rgba.size)
    // Verify exact pixel values match thumbhash.js: first [255, 0, 43, 255], last [0, 209, 252, 255].
    assertArrayEquals(
      intArrayOf(255, 0, 43, 255),
      intArrayOf(
        decoded.rgba[0].toInt() and 0xFF,
        decoded.rgba[1].toInt() and 0xFF,
        decoded.rgba[2].toInt() and 0xFF,
        decoded.rgba[3].toInt() and 0xFF,
      ),
    )
    val last = decoded.rgba.size - 4
    assertArrayEquals(
      intArrayOf(0, 209, 252, 255),
      intArrayOf(
        decoded.rgba[last].toInt() and 0xFF,
        decoded.rgba[last + 1].toInt() and 0xFF,
        decoded.rgba[last + 2].toInt() and 0xFF,
        decoded.rgba[last + 3].toInt() and 0xFF,
      ),
    )

    // Golden landscape alpha ThumbHash produced by thumbhash.js (32x19).
    val alphaDecoded = decodeThumbHashRgba("5CeBA4ArB513iIWAd6gLl3CKeIiHiIg=")
    assertNotNull(alphaDecoded)
    assertEquals(32, alphaDecoded!!.width)
    assertEquals(19, alphaDecoded.height)
    assertEquals(167, alphaDecoded.rgba[3].toInt() and 0xFF)
    assertEquals(223, alphaDecoded.rgba[alphaDecoded.rgba.size - 1].toInt() and 0xFF)

    // Invalid ThumbHash returns null cleanly.
    assertNull(decodeThumbHashRgba("not-valid"))
    assertNull(decodeThumbHashRgba("AAAA"))

    // Extracted 4-color cover palette keeps dark ground and luminous accent.
    val pal = extractVisualizerPalette(decoded.rgba)
    val groundLuma = pal.ground.r * 0.2126f + pal.ground.g * 0.7152f + pal.ground.b * 0.0722f
    val accentLuma = pal.accent.r * 0.2126f + pal.accent.g * 0.7152f + pal.accent.b * 0.0722f
    assertTrue("Ground should stay dark, got luma=$groundLuma", groundLuma < 0.22f)
    assertTrue("Accent should be bright, got luma=$accentLuma", accentLuma > 0.45f)

    // Prop parser handles hex list, float list, map, and single hex string.
    val fromHex = parsePaletteProp(listOf("#0d0f1c", "#3857ad", "#ad479e", "#6be0f0"))
    assertNotNull(fromHex)
    assertEquals(0x0d / 255f, fromHex!!.ground.r, 1e-4f)
    assertEquals(0xf0 / 255f, fromHex.accent.b, 1e-4f)

    val fromFloats = parsePaletteProp(listOf(0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 0.9, 0.8))
    assertNotNull(fromFloats)
    assertEquals(0.1f, fromFloats!!.ground.r, 1e-4f)
    assertEquals(1.0f, fromFloats.accent.r, 1e-4f)
  }

  @Test fun orientationClassifierAppliesHysteresisAroundCardinalAngles() {
    assertEquals("portrait", classifyOrientationDegrees(0, null))
    assertEquals("portrait", classifyOrientationDegrees(350, null))
    assertEquals("portrait", classifyOrientationDegrees(20, null))
    // Dead-band holds previous orientation instead of flickering.
    assertEquals("portrait", classifyOrientationDegrees(45, "portrait"))
    assertEquals("landscape", classifyOrientationDegrees(45, "landscape"))
    // Enters landscape within ±25° of 90° and 270°.
    assertEquals("landscape", classifyOrientationDegrees(88, "portrait"))
    assertEquals("landscape", classifyOrientationDegrees(272, "portrait"))
    // Unknown (-1, flat) preserves current orientation.
    assertEquals("landscape", classifyOrientationDegrees(-1, "landscape"))
  }

  @Test fun allGeneratedShadersArePresentAndValidGlslEs300() {
    assertEquals(6, VisualizerMode.values().size)
    assertEquals(VisualizerMode.STUDIO_SCOPE, VisualizerMode.fromId("studio-scope"))
    assertEquals(VisualizerMode.LIQUID_AURA, VisualizerMode.fromId("unknown-mode"))

    val vertex = VisualizerShaders.vertexES300
    assertTrue(vertex.contains("#version 300 es"))
    assertTrue(vertex.contains("gl_VertexID"))
    assertTrue(vertex.contains("vUv"))

    val fragments = mapOf(
      "liquidAuraES300" to VisualizerShaders.liquidAuraES300,
      "feedbackWarpPassES300" to VisualizerShaders.feedbackWarpPassES300,
      "feedbackWarpDisplayES300" to VisualizerShaders.feedbackWarpDisplayES300,
      "studioScopePassES300" to VisualizerShaders.studioScopePassES300,
      "studioScopeDisplayES300" to VisualizerShaders.studioScopeDisplayES300,
      "sonicRidgeES300" to VisualizerShaders.sonicRidgeES300,
      "harmonicCymaticsES300" to VisualizerShaders.harmonicCymaticsES300,
      "coverStageES300" to VisualizerShaders.coverStageES300,
    )
    for ((name, source) in fragments) {
      assertTrue("$name missing #version 300 es", source.contains("#version 300 es"))
      assertTrue("$name missing std140 Uniforms block", source.contains("layout(std140) uniform Uniforms"))
      assertTrue("$name missing uAudioTex", source.contains("uAudioTex"))
      assertTrue("$name missing uPrevTex", source.contains("uPrevTex"))
      assertTrue("$name missing uHistoryTex", source.contains("uHistoryTex"))
      assertTrue("$name missing uCoverTex", source.contains("uCoverTex"))
      assertTrue("$name missing fragColor output", source.contains("fragColor"))
    }
  }
}
