package com.squirmy.audio

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

internal object VisualizerConstants {
  const val SPECTRUM_BINS = 64
  const val WAVEFORM_SAMPLES = 128
  const val HISTORY_ROWS = 64
  const val TELEMETRY_BANDS = 32
  const val TELEMETRY_FRAME_BYTES = 48
  const val TELEMETRY_FRAME_MAGIC = 0x51
  const val UNIFORM_FLOAT_COUNT = 48
}

internal enum class VisualizerMode(
  val id: String,
  val usesFeedback: Boolean,
  val usesHistory: Boolean,
  val usesCover: Boolean,
  val usesStereo: Boolean,
) {
  LIQUID_AURA("liquid-aura", usesFeedback = false, usesHistory = false, usesCover = false, usesStereo = false),
  FEEDBACK_WARP("feedback-warp", usesFeedback = true, usesHistory = false, usesCover = false, usesStereo = true),
  STUDIO_SCOPE("studio-scope", usesFeedback = true, usesHistory = false, usesCover = false, usesStereo = true),
  SONIC_RIDGE("sonic-ridge", usesFeedback = false, usesHistory = true, usesCover = false, usesStereo = false),
  HARMONIC_CYMATICS("harmonic-cymatics", usesFeedback = false, usesHistory = false, usesCover = false, usesStereo = false),
  COVER_STAGE("cover-stage", usesFeedback = false, usesHistory = false, usesCover = true, usesStereo = false);

  companion object {
    fun fromId(id: String?): VisualizerMode =
      values().firstOrNull { it.id == id } ?: LIQUID_AURA
  }
}

internal data class RgbColor(val r: Float, val g: Float, val b: Float)

internal data class VisualizerPalette(
  val ground: RgbColor,
  val primary: RgbColor,
  val secondary: RgbColor,
  val accent: RgbColor,
)

internal fun defaultVisualizerPalette(): VisualizerPalette = DEFAULT_VISUALIZER_PALETTE

private val DEFAULT_VISUALIZER_PALETTE = VisualizerPalette(
  ground = RgbColor(0.05f, 0.06f, 0.11f),
  primary = RgbColor(0.22f, 0.34f, 0.68f),
  secondary = RgbColor(0.68f, 0.28f, 0.62f),
  accent = RgbColor(0.42f, 0.88f, 0.94f),
)

internal data class VisualizerBeatInput(
  val bpm: Double? = null,
  val beatOffsetMs: Double? = null,
  val energy: Double? = null,
  val danceability: Double? = null,
  val introEndMs: Double? = null,
  val outroStartMs: Double? = null,
  val camelot: String? = null,
  val key: String? = null,
  val keyIndex: Int? = null,
)

internal data class VisualizerBeatState(
  val bpm: Float,
  val beatLocked: Boolean,
  val beatPhase: Float,
  val beatPulse: Float,
  val barPhase: Float,
  val phraseIndex: Int,
  val sectionState: Int,
  val trackEnergy: Float,
  val danceability: Float,
  val keyIndex: Int,
)

internal class VisualizerFrame {
  val spectrum = FloatArray(VisualizerConstants.SPECTRUM_BINS)
  val peaks = FloatArray(VisualizerConstants.SPECTRUM_BINS)
  val smoothSpectrum = FloatArray(VisualizerConstants.SPECTRUM_BINS)
  val prevSpectrum = FloatArray(VisualizerConstants.SPECTRUM_BINS)
  val waveformL = FloatArray(VisualizerConstants.WAVEFORM_SAMPLES)
  val waveformR = FloatArray(VisualizerConstants.WAVEFORM_SAMPLES)
  var subBass: Float = 0f
  var bass: Float = 0f
  var mid: Float = 0f
  var vocal: Float = 0f
  var high: Float = 0f
  var energy: Float = 0f
  var onset: Float = 0f
  var centroid: Float = 0.35f
  var stereoWidth: Float = 0.25f
  var rmsL: Float = 0f
  var rmsR: Float = 0f

  fun reset() {
    spectrum.fill(0f)
    peaks.fill(0f)
    smoothSpectrum.fill(0f)
    prevSpectrum.fill(0f)
    waveformL.fill(0f)
    waveformR.fill(0f)
    subBass = 0f
    bass = 0f
    mid = 0f
    vocal = 0f
    high = 0f
    energy = 0f
    onset = 0f
    centroid = 0.35f
    stereoWidth = 0.25f
    rmsL = 0f
    rmsR = 0f
  }
}

private val PITCH_CLASSES = mapOf(
  "c" to 0, "b#" to 0,
  "c#" to 1, "db" to 1,
  "d" to 2,
  "d#" to 3, "eb" to 3,
  "e" to 4, "fb" to 4,
  "f" to 5, "e#" to 5,
  "f#" to 6, "gb" to 6,
  "g" to 7,
  "g#" to 8, "ab" to 8,
  "a" to 9,
  "a#" to 10, "bb" to 10,
  "b" to 11, "cb" to 11,
)

private val MINOR_PC_TO_WHEEL = intArrayOf(4, 11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9)
private val MAJOR_PC_TO_WHEEL = intArrayOf(7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5, 0)
private val CAMELOT_REGEX = Regex("^\\s*(1[0-2]|[1-9])\\s*([abAB])\\s*$")
private val KEY_REGEX = Regex("^([a-g][#b]?)\\s*(m|min|minor|maj|major)?$")
private val HEX6_REGEX = Regex("^[0-9a-fA-F]{6}$")

/**
 * Parses Camelot notation ("8A", "11B") or musical key ("A minor", "F# major") into 0..23:
 * 0..11 for 1A..12A (minor), 12..23 for 1B..12B (major). Defaults to 7 (8A / A minor).
 */
internal fun parseKeyIndex(camelot: String? = null, key: String? = null): Int {
  if (!camelot.isNullOrBlank()) {
    val m = CAMELOT_REGEX.matchEntire(camelot)
    if (m != null) {
      val num = m.groupValues[1].toInt() - 1
      val isMajor = m.groupValues[2].equals("B", ignoreCase = true)
      return num + if (isMajor) 12 else 0
    }
  }
  if (!key.isNullOrBlank()) {
    val cleaned = key.trim().lowercase().replace('♯', '#').replace('♭', 'b')
    val m = KEY_REGEX.matchEntire(cleaned)
    if (m != null) {
      val pc = PITCH_CLASSES[m.groupValues[1]]
      if (pc != null) {
        val suffix = m.groupValues[2].ifEmpty { "major" }
        val isMinor = suffix == "m" || suffix.startsWith("min")
        return if (isMinor) MINOR_PC_TO_WHEEL[pc] else 12 + MAJOR_PC_TO_WHEEL[pc]
      }
    }
  }
  return 7
}

/**
 * Computes exact beat phase, 4-beat bar phase, 4-bar phrase index, and song section state
 * from playback position and TrackSonic / PlaybackTiming metadata.
 */
internal fun computeBeatState(positionMs: Double, input: VisualizerBeatInput? = null): VisualizerBeatState {
  val rawBpm = input?.bpm
  val hasRealBpm = rawBpm != null && rawBpm.isFinite() && rawBpm in 40.0..240.0
  val bpm = if (hasRealBpm) rawBpm!! else 120.0
  val beatMs = 60_000.0 / bpm
  val offset = input?.beatOffsetMs?.takeIf { it.isFinite() } ?: 0.0
  val beatsElapsed = max(0.0, (positionMs - offset) / beatMs)
  val beatPhase = (beatsElapsed - floor(beatsElapsed)).toFloat()
  val beatPulse = exp(-beatPhase * 6.5).toFloat()
  val barBeats = beatsElapsed / 4.0
  val barPhase = (barBeats - floor(barBeats)).toFloat()
  val phraseIndex = floor(beatsElapsed / 16.0).toInt()

  val introEnd = input?.introEndMs?.takeIf { it.isFinite() }
  val outroStart = input?.outroStartMs?.takeIf { it.isFinite() }
  val sectionState = when {
    introEnd != null && introEnd > 0.0 && positionMs < introEnd -> 0
    outroStart != null && outroStart > 0.0 && positionMs >= outroStart -> 2
    else -> 1
  }

  val keyIdx = input?.keyIndex?.coerceIn(0, 23) ?: parseKeyIndex(input?.camelot, input?.key)
  val trackEnergy = (input?.energy?.takeIf { it.isFinite() } ?: 0.55).toFloat().coerceIn(0f, 1f)
  val danceability = (input?.danceability?.takeIf { it.isFinite() } ?: 0.5).toFloat().coerceIn(0f, 1f)

  return VisualizerBeatState(
    bpm = bpm.toFloat(),
    beatLocked = hasRealBpm && input?.beatOffsetMs != null && input.beatOffsetMs.isFinite(),
    beatPhase = beatPhase,
    beatPulse = beatPulse,
    barPhase = barPhase,
    phraseIndex = phraseIndex,
    sectionState = sectionState,
    trackEnergy = trackEnergy,
    danceability = danceability,
    keyIndex = keyIdx,
  )
}

/**
 * Extracts normalized audio features from 64-band native FFT snapshots (adaptive 36 dB
 * auto-ceiling, falling peak caps, 5 musical bands, spectral flux onset, centroid, stereo width,
 * and L/R RMS) and provides the TrackSonic beat-grid synthesizer fallback.
 */
internal class VisualizerAudioProcessor {
  companion object {
    private const val DYNAMIC_RANGE_DB = 36f
    private const val FLOOR_DB = -88f
    private const val CEILING_MIN_DB = -52f
    private const val CEILING_DEFAULT_DB = -26f

    fun computeBeatState(positionMs: Double, input: VisualizerBeatInput? = null): VisualizerBeatState =
      com.squirmy.audio.computeBeatState(positionMs, input)
  }

  private var ceilingDb = CEILING_DEFAULT_DB
  private val rawDb = FloatArray(VisualizerConstants.SPECTRUM_BINS) { FLOOR_DB }
  private val prevMag = FloatArray(VisualizerConstants.SPECTRUM_BINS)
  private val peakHold = FloatArray(VisualizerConstants.SPECTRUM_BINS)
  private val peakVel = FloatArray(VisualizerConstants.SPECTRUM_BINS)
  private var fluxAvg = 0.04f
  private var onsetEnv = 0f

  fun reset() {
    ceilingDb = CEILING_DEFAULT_DB
    rawDb.fill(FLOOR_DB)
    prevMag.fill(0f)
    peakHold.fill(0f)
    peakVel.fill(0f)
    fluxAvg = 0.04f
    onsetEnv = 0f
  }

  fun updateFromSnapshot(snapshot: RichSpectrumSnapshot, dtSec: Float, out: VisualizerFrame) {
    updateFromBinnedDb(
      bandsDb = snapshot.bandsDb,
      waveL = snapshot.waveL,
      waveR = snapshot.waveR,
      dtSec = dtSec,
      out = out,
      precomputedRmsL = snapshot.rmsL,
      precomputedRmsR = snapshot.rmsR,
      precomputedStereoWidth = snapshot.stereoWidth,
    )
  }

  fun updateFromBinnedDb(
    bandsDb: FloatArray,
    waveL: FloatArray?,
    waveR: FloatArray?,
    dtSec: Float,
    out: VisualizerFrame,
    precomputedRmsL: Float? = null,
    precomputedRmsR: Float? = null,
    precomputedStereoWidth: Float? = null,
  ) {
    val dt = dtSec.coerceIn(1f / 240f, 0.1f)
    val bins = VisualizerConstants.SPECTRUM_BINS
    var frameMaxDb = FLOOR_DB
    val len = min(bandsDb.size, bins)
    for (i in 0 until len) {
      val db = bandsDb[i]
      val value = if (db.isFinite()) db else FLOOR_DB
      rawDb[i] = value
      if (value > frameMaxDb) frameMaxDb = value
    }
    for (i in len until bins) rawDb[i] = FLOOR_DB

    // Adaptive auto-ceiling: fast rise on loud hits, slow glide down so quiet passages breathe.
    val targetCeiling = max(frameMaxDb, CEILING_MIN_DB)
    ceilingDb += if (targetCeiling > ceilingDb) {
      (targetCeiling - ceilingDb) * (1f - exp(-dt * 14f))
    } else {
      (targetCeiling - ceilingDb) * (1f - exp(-dt * 0.75f))
    }

    val floor = ceilingDb - DYNAMIC_RANGE_DB
    val invRange = 1f / DYNAMIC_RANGE_DB
    val specAttack = 1f - exp(-dt * 34f)
    val specRelease = 1f - exp(-dt * 12f)
    val smoothLerp = 1f - exp(-dt * 7.5f)

    var flux = 0f
    var weightedFreq = 0f
    var magSum = 0f

    for (i in 0 until bins) {
      out.prevSpectrum[i] = out.spectrum[i]
      val norm = ((rawDb[i] - floor) * invRange).coerceIn(0f, 1f)
      val shaped = norm.toDouble().pow(1.12).toFloat()
      val prev = out.spectrum[i]
      val k = if (shaped > prev) specAttack else specRelease
      val next = prev + (shaped - prev) * k
      out.spectrum[i] = next
      out.smoothSpectrum[i] = out.smoothSpectrum[i] + (next - out.smoothSpectrum[i]) * smoothLerp

      if (next >= peakHold[i]) {
        peakHold[i] = next
        peakVel[i] = 0f
      } else {
        peakVel[i] += dt * 1.45f
        peakHold[i] = max(next, peakHold[i] - peakVel[i] * dt)
      }
      out.peaks[i] = peakHold[i]

      val diff = shaped - prevMag[i]
      if (diff > 0f) flux += diff
      prevMag[i] = shaped

      weightedFreq += (i.toFloat() / (bins - 1)) * next
      magSum += next
    }

    out.subBass = bandMean(out.spectrum, 0, 10)
    out.bass = bandMean(out.spectrum, 10, 24)
    out.mid = bandMean(out.spectrum, 24, 44)
    out.vocal = bandMean(out.spectrum, 26, 49)
    out.high = bandMean(out.spectrum, 44, 64)
    out.energy = (out.subBass * 0.25f + out.bass * 0.30f + out.mid * 0.28f + out.high * 0.17f).coerceIn(0f, 1f)
    out.centroid = if (magSum > 1e-4f) (weightedFreq / magSum).coerceIn(0f, 1f) else 0.35f

    val normFlux = flux / bins
    fluxAvg += (normFlux - fluxAvg) * (1f - exp(-dt * 4f))
    val rawSpike = max(0f, (normFlux - fluxAvg * 1.32f) * 8.5f)
    onsetEnv = if (rawSpike > onsetEnv) min(1f, rawSpike) else onsetEnv * exp(-dt * 9.5f)
    out.onset = onsetEnv.coerceIn(0f, 1f)

    if (waveL != null && waveL.isNotEmpty()) {
      val right = if (waveR != null && waveR.size == waveL.size) waveR else waveL
      val count = VisualizerConstants.WAVEFORM_SAMPLES
      if (waveL.size == count && precomputedRmsL != null && precomputedRmsR != null && precomputedStereoWidth != null) {
        System.arraycopy(waveL, 0, out.waveformL, 0, count)
        System.arraycopy(right, 0, out.waveformR, 0, count)
        out.rmsL = precomputedRmsL.coerceIn(0f, 1f)
        out.rmsR = precomputedRmsR.coerceIn(0f, 1f)
        out.stereoWidth = precomputedStereoWidth.coerceIn(0f, 1f)
      } else {
        updateWaveforms(waveL, waveR, out)
      }
    } else {
      out.waveformL.fill(0f)
      out.waveformR.fill(0f)
      out.rmsL = precomputedRmsL?.coerceIn(0f, 1f) ?: 0f
      out.rmsR = precomputedRmsR?.coerceIn(0f, 1f) ?: 0f
      out.stereoWidth = precomputedStereoWidth?.coerceIn(0f, 1f) ?: 0f
    }
  }

  /**
   * Zero-bandwidth TrackSonic beat-grid synthesizer: drives smooth musical visuals when live
   * audio is unavailable (paused, remote without telemetry, or passthrough).
   */
  fun synthesize(
    out: VisualizerFrame,
    timeSec: Float,
    beat: VisualizerBeatState,
    playing: Boolean,
    dtSec: Float,
  ) {
    val dt = dtSec.coerceIn(1f / 240f, 0.1f)
    val sectionScale = when (beat.sectionState) {
      0 -> 0.68f
      2 -> 0.62f
      else -> 1.0f
    }
    val energyBase = if (playing) (0.35f + 0.65f * beat.trackEnergy) * sectionScale else 0.06f
    val kick = if (playing) beat.beatPulse * (0.45f + 0.55f * beat.danceability) else 0f
    val beatInBar = beat.barPhase * 4f
    val snareDist = min(abs(beatInBar - 1f), abs(beatInBar - 3f))
    val snareHit = if (playing && snareDist < 0.25f) {
      exp(-snareDist * 18f) * (0.4f + 0.6f * beat.trackEnergy)
    } else {
      0f
    }

    val specFollow = 1f - exp(-dt * 18f)
    val smoothLerp = 1f - exp(-dt * 8f)
    val bins = VisualizerConstants.SPECTRUM_BINS
    val t = timeSec.toDouble()

    for (i in 0 until bins) {
      out.prevSpectrum[i] = out.spectrum[i]
      val u = i.toDouble() / (bins - 1)
      val bassProfile = exp(-((u - 0.12) / 0.18).pow(2.0)) * (0.48 + 0.62 * kick)
      val midSin = sin(t * 2.1 + u * 8.0)
      val midProfile = exp(-((u - 0.44) / 0.24).pow(2.0)) * (0.32 + 0.34 * midSin * midSin + 0.35 * snareHit)
      val highSin = sin(t * 5.7 + i * 0.9)
      val highProfile = exp(-((u - 0.8) / 0.22).pow(2.0)) * (0.18 + 0.28 * highSin * highSin + 0.4 * snareHit)
      val target = ((bassProfile + midProfile + highProfile) * energyBase).toFloat().coerceIn(0f, 1f)
      val next = out.spectrum[i] + (target - out.spectrum[i]) * specFollow
      out.spectrum[i] = next
      out.smoothSpectrum[i] = out.smoothSpectrum[i] + (next - out.smoothSpectrum[i]) * smoothLerp
      out.peaks[i] = if (next >= out.peaks[i]) next else max(next, out.peaks[i] - dt * 0.45f)
    }

    out.subBass = bandMean(out.spectrum, 0, 10)
    out.bass = bandMean(out.spectrum, 10, 24)
    out.mid = bandMean(out.spectrum, 24, 44)
    out.vocal = bandMean(out.spectrum, 26, 49)
    out.high = bandMean(out.spectrum, 44, 64)
    out.energy = (out.subBass * 0.25f + out.bass * 0.30f + out.mid * 0.28f + out.high * 0.17f).coerceIn(0f, 1f)
    out.onset = max(kick * 0.78f, snareHit * 0.92f).coerceIn(0f, 1f)
    out.centroid = (0.28f + 0.42f * out.high + 0.22f * out.mid).coerceIn(0f, 1f)

    val amp = if (playing) 0.24f + 0.48f * out.energy else 0.03f
    val f1 = 2.0 + (beat.keyIndex % 5) * 0.5
    val f2 = f1 * 1.5
    val phase = t * (beat.bpm / 60.0) * PI
    val count = VisualizerConstants.WAVEFORM_SAMPLES
    for (i in 0 until count) {
      val angle = (i.toDouble() / count) * PI * 2.0
      val l = sin(angle * f1 + phase) * 0.65 + sin(angle * f2 - phase * 1.3) * 0.35
      val r = sin(angle * f1 + phase + 0.65) * 0.65 + cos(angle * f2 + phase * 1.1) * 0.35
      out.waveformL[i] = (l * amp).toFloat().coerceIn(-1f, 1f)
      out.waveformR[i] = (r * amp).toFloat().coerceIn(-1f, 1f)
    }
    out.rmsL = (amp * 0.92f).coerceIn(0f, 1f)
    out.rmsR = (amp * 0.88f).coerceIn(0f, 1f)
    out.stereoWidth = if (playing) 0.45f else 0.10f
  }
}

private fun bandMean(arr: FloatArray, start: Int, end: Int): Float {
  var sum = 0f
  val hi = min(end, arr.size)
  val count = max(1, hi - start)
  for (i in start until hi) sum += arr[i]
  return (sum / count).coerceIn(0f, 1f)
}

private fun updateWaveforms(waveL: FloatArray, waveR: FloatArray?, out: VisualizerFrame) {
  val right = if (waveR != null && waveR.size == waveL.size) waveR else waveL
  val isMono = right === waveL
  val len = waveL.size
  val span = min(len, 512)
  var trigger = 0
  if (len > span) {
    val limit = min(len - span, len - 2)
    for (i in 1 until limit) {
      if (waveL[i - 1] <= 0f && waveL[i] > 0f) {
        trigger = i
        break
      }
    }
  }
  val usable = max(1, len - trigger)
  val count = VisualizerConstants.WAVEFORM_SAMPLES
  val stride = max(1, usable / count)

  var sumL2 = 0.0
  var sumR2 = 0.0
  var sumMid2 = 0.0
  var sumSide2 = 0.0
  for (i in 0 until count) {
    val idx = min(len - 1, trigger + i * stride)
    val l = waveL[idx].coerceIn(-1f, 1f)
    val r = right[idx].coerceIn(-1f, 1f)
    out.waveformL[i] = l
    out.waveformR[i] = r
    val ld = l.toDouble()
    val rd = r.toDouble()
    sumL2 += ld * ld
    sumR2 += rd * rd
    val mid = (ld + rd) * 0.5
    val side = (ld - rd) * 0.5
    sumMid2 += mid * mid
    sumSide2 += side * side
  }
  out.rmsL = (sqrt(sumL2 / count) * 2.15).toFloat().coerceIn(0f, 1f)
  out.rmsR = (sqrt(sumR2 / count) * 2.15).toFloat().coerceIn(0f, 1f)
  out.stereoWidth = if (isMono) {
    0.18f
  } else {
    val m = sqrt(sumMid2 / count)
    val s = sqrt(sumSide2 / count)
    if (m + s > 1e-5) ((s / (m + s)) * 2.0).toFloat().coerceIn(0f, 1f) else 0f
  }
}

// ---------------------------------------------------------------------------
// 48-byte Binary Telemetry Codec & Thread-Safe Jitter Buffer
// ---------------------------------------------------------------------------

internal data class TelemetryFrame(
  val serverTimeMs: Double,
  val playing: Boolean,
  val stereoValid: Boolean,
  val beatLocked: Boolean,
  val bass: Float,
  val mid: Float,
  val high: Float,
  val onset: Float,
  val rmsL: Float,
  val rmsR: Float,
  val bands: FloatArray,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is TelemetryFrame) return false
    return serverTimeMs == other.serverTimeMs &&
      playing == other.playing &&
      stereoValid == other.stereoValid &&
      beatLocked == other.beatLocked &&
      bass == other.bass &&
      mid == other.mid &&
      high == other.high &&
      onset == other.onset &&
      rmsL == other.rmsL &&
      rmsR == other.rmsR &&
      bands.contentEquals(other.bands)
  }

  override fun hashCode(): Int {
    var result = serverTimeMs.hashCode()
    result = 31 * result + playing.hashCode()
    result = 31 * result + stereoValid.hashCode()
    result = 31 * result + beatLocked.hashCode()
    result = 31 * result + bass.hashCode()
    result = 31 * result + mid.hashCode()
    result = 31 * result + high.hashCode()
    result = 31 * result + onset.hashCode()
    result = 31 * result + rmsL.hashCode()
    result = 31 * result + rmsR.hashCode()
    result = 31 * result + bands.contentHashCode()
    return result
  }
}

/**
 * 48-byte binary live visualizer telemetry codec with exact wire parity to
 * `packages/visualizers/src/telemetry.ts`:
 *  [0]      magic (0x51)
 *  [1]      flags (bit 0 = playing, bit 1 = stereoValid, bit 2 = beatLocked)
 *  [2..9]   serverTimeMs (float64 little-endian)
 *  [10..15] bass, mid, high, onset, rmsL, rmsR (uint8)
 *  [16..47] 32 quantized log-spaced spectrum bands (uint8)
 */
internal object VisualizerTelemetry {
  private const val FLAG_PLAYING = 1 shl 0
  private const val FLAG_STEREO_VALID = 1 shl 1
  private const val FLAG_BEAT_LOCKED = 1 shl 2

  private fun clampByte(v: Float): Byte {
    val n = (v * 255f).roundToInt().coerceIn(0, 255)
    return n.toByte()
  }

  fun encode(
    serverTimeMs: Double,
    playing: Boolean,
    stereoValid: Boolean = false,
    beatLocked: Boolean = false,
    bass: Float,
    mid: Float,
    high: Float,
    onset: Float,
    rmsL: Float,
    rmsR: Float,
    spectrum: FloatArray,
    out: ByteArray = ByteArray(VisualizerConstants.TELEMETRY_FRAME_BYTES),
  ): ByteArray {
    require(out.size >= VisualizerConstants.TELEMETRY_FRAME_BYTES) {
      "Telemetry buffer must be at least ${VisualizerConstants.TELEMETRY_FRAME_BYTES} bytes"
    }
    out[0] = VisualizerConstants.TELEMETRY_FRAME_MAGIC.toByte()
    var flags = 0
    if (playing) flags = flags or FLAG_PLAYING
    if (stereoValid) flags = flags or FLAG_STEREO_VALID
    if (beatLocked) flags = flags or FLAG_BEAT_LOCKED
    out[1] = flags.toByte()

    ByteBuffer.wrap(out, 0, VisualizerConstants.TELEMETRY_FRAME_BYTES)
      .order(ByteOrder.LITTLE_ENDIAN)
      .putDouble(2, serverTimeMs)

    out[10] = clampByte(bass)
    out[11] = clampByte(mid)
    out[12] = clampByte(high)
    out[13] = clampByte(onset)
    out[14] = clampByte(rmsL)
    out[15] = clampByte(rmsR)

    val bands = VisualizerConstants.TELEMETRY_BANDS
    if (spectrum.size >= VisualizerConstants.SPECTRUM_BINS) {
      for (i in 0 until bands) {
        val avg = (spectrum[i * 2] + spectrum[i * 2 + 1]) * 0.5f
        out[16 + i] = clampByte(avg)
      }
    } else {
      for (i in 0 until bands) {
        val idx = min(spectrum.size - 1, i)
        out[16 + i] = if (idx >= 0) clampByte(spectrum[idx]) else 0
      }
    }
    return out
  }

  fun encodeVisualizerFrame(
    frame: VisualizerFrame,
    serverTimeMs: Double,
    playing: Boolean,
    beatLocked: Boolean = false,
    out: ByteArray = ByteArray(VisualizerConstants.TELEMETRY_FRAME_BYTES),
  ): ByteArray = encode(
    serverTimeMs = serverTimeMs,
    playing = playing,
    stereoValid = frame.stereoWidth > 0.01f,
    beatLocked = beatLocked,
    bass = frame.bass,
    mid = frame.mid,
    high = frame.high,
    onset = frame.onset,
    rmsL = frame.rmsL,
    rmsR = frame.rmsR,
    spectrum = frame.spectrum,
    out = out,
  )

  fun decode(bytes: ByteArray): TelemetryFrame? {
    if (bytes.size != VisualizerConstants.TELEMETRY_FRAME_BYTES) return null
    if ((bytes[0].toInt() and 0xFF) != VisualizerConstants.TELEMETRY_FRAME_MAGIC) return null
    val serverTimeMs = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).getDouble(2)
    if (!serverTimeMs.isFinite()) return null

    val flags = bytes[1].toInt() and 0xFF
    val bands = FloatArray(VisualizerConstants.TELEMETRY_BANDS) { i ->
      (bytes[16 + i].toInt() and 0xFF) / 255f
    }
    return TelemetryFrame(
      serverTimeMs = serverTimeMs,
      playing = (flags and FLAG_PLAYING) != 0,
      stereoValid = (flags and FLAG_STEREO_VALID) != 0,
      beatLocked = (flags and FLAG_BEAT_LOCKED) != 0,
      bass = (bytes[10].toInt() and 0xFF) / 255f,
      mid = (bytes[11].toInt() and 0xFF) / 255f,
      high = (bytes[12].toInt() and 0xFF) / 255f,
      onset = (bytes[13].toInt() and 0xFF) / 255f,
      rmsL = (bytes[14].toInt() and 0xFF) / 255f,
      rmsR = (bytes[15].toInt() and 0xFF) / 255f,
      bands = bands,
    )
  }

  fun encodeBase64(bytes: ByteArray): String = Base64Codec.encode(bytes)

  fun decodeBase64(base64: String): TelemetryFrame? {
    val bytes = Base64Codec.decode(base64) ?: return null
    return decode(bytes)
  }
}

/**
 * Thread-safe clock-synced jitter buffer for remote & Listen Together telemetry.
 * Buffers ~100 ms of timestamped frames, linearly interpolates at render rate, upsamples
 * 32 -> 64 bands, reconstructs phase-coherent stereo waveforms, and falls back after 650 ms stale.
 */
internal class RemoteTelemetryBuffer(
  private val delayMs: Double = DEFAULT_BUFFER_DELAY_MS,
  private val staleMs: Long = STALE_TIMEOUT_MS,
) {
  companion object {
    const val DEFAULT_BUFFER_DELAY_MS = 100.0
    const val STALE_TIMEOUT_MS = 650L
    private const val MAX_QUEUED_FRAMES = 48
  }

  private val lock = Any()
  private val queue = ArrayDeque<TelemetryFrame>(MAX_QUEUED_FRAMES + 1)
  private var lastArrivalLocalMs = Long.MIN_VALUE
  private var phaseAccum = 0.0

  fun clear() {
    synchronized(lock) {
      queue.clear()
      lastArrivalLocalMs = Long.MIN_VALUE
      phaseAccum = 0.0
    }
  }

  fun push(bytes: ByteArray, localNowMs: Long = System.currentTimeMillis()): Boolean {
    val frame = VisualizerTelemetry.decode(bytes) ?: return false
    return push(frame, localNowMs)
  }

  fun push(frame: TelemetryFrame, localNowMs: Long = System.currentTimeMillis()): Boolean {
    synchronized(lock) {
      lastArrivalLocalMs = localNowMs
      if (queue.isNotEmpty()) {
        val last = queue.last()
        if (frame.serverTimeMs < last.serverTimeMs - 2000.0) {
          queue.clear()
          queue.addLast(frame)
          return true
        }
        if (frame.serverTimeMs <= last.serverTimeMs) {
          return true
        }
      }
      queue.addLast(frame)
      while (queue.size > MAX_QUEUED_FRAMES) {
        queue.removeFirst()
      }
      return true
    }
  }

  fun isLive(localNowMs: Long = System.currentTimeMillis()): Boolean {
    synchronized(lock) {
      return isLiveLocked(localNowMs)
    }
  }

  private fun isLiveLocked(localNowMs: Long): Boolean {
    if (queue.isEmpty() || lastArrivalLocalMs == Long.MIN_VALUE) return false
    return (localNowMs - lastArrivalLocalMs) <= staleMs
  }

  /**
   * Samples interpolated live telemetry at `serverNowMs - delayMs` into `out`.
   * Returns true if live telemetry populated `out`, or false when stale/empty so caller falls back.
   */
  fun sample(
    serverNowMs: Double,
    dtSec: Float,
    out: VisualizerFrame,
    localNowMs: Long = System.currentTimeMillis(),
  ): Boolean {
    val a: TelemetryFrame
    val b: TelemetryFrame
    val alpha: Float

    synchronized(lock) {
      if (!isLiveLocked(localNowMs) || queue.isEmpty()) return false
      val targetTime = serverNowMs - delayMs
      while (queue.size > 2 && queue[1].serverTimeMs <= targetTime) {
        queue.removeFirst()
      }

      val latest = queue.last()
      if (serverNowMs - latest.serverTimeMs > staleMs + delayMs) {
        return false
      }

      var leftFrame = queue.first()
      var rightFrame = leftFrame
      var t = 0f
      if (queue.size >= 2) {
        for (i in 0 until queue.size - 1) {
          val curr = queue[i]
          val next = queue[i + 1]
          if (targetTime >= curr.serverTimeMs && targetTime <= next.serverTimeMs) {
            leftFrame = curr
            rightFrame = next
            val span = max(1.0, next.serverTimeMs - curr.serverTimeMs)
            t = ((targetTime - curr.serverTimeMs) / span).toFloat().coerceIn(0f, 1f)
            break
          }
          if (i == queue.size - 2 && targetTime > next.serverTimeMs) {
            leftFrame = next
            rightFrame = next
            t = 0f
          }
        }
      }
      a = leftFrame
      b = rightFrame
      alpha = t
    }

    val dt = dtSec.coerceIn(1f / 240f, 0.1f)
    val smoothLerp = 1f - exp(-dt * 8.5f)
    val bins = VisualizerConstants.SPECTRUM_BINS
    val tBands = VisualizerConstants.TELEMETRY_BANDS

    var weightedFreq = 0f
    var magSum = 0f
    for (i in 0 until bins) {
      out.prevSpectrum[i] = out.spectrum[i]
      val pos = (i.toFloat() / (bins - 1)) * (tBands - 1)
      val i0 = floor(pos).toInt()
      val i1 = min(tBands - 1, i0 + 1)
      val frac = pos - i0

      val valA = a.bands[i0] * (1f - frac) + a.bands[i1] * frac
      val valB = b.bands[i0] * (1f - frac) + b.bands[i1] * frac
      val value = (valA + (valB - valA) * alpha).coerceIn(0f, 1f)

      out.spectrum[i] = value
      out.smoothSpectrum[i] = out.smoothSpectrum[i] + (value - out.smoothSpectrum[i]) * smoothLerp
      out.peaks[i] = if (value >= out.peaks[i]) value else max(value, out.peaks[i] - dt * 0.55f)

      weightedFreq += (i.toFloat() / (bins - 1)) * value
      magSum += value
    }

    fun lerp(x: Float, y: Float): Float = (x + (y - x) * alpha).coerceIn(0f, 1f)
    out.bass = lerp(a.bass, b.bass)
    out.mid = lerp(a.mid, b.mid)
    out.high = lerp(a.high, b.high)
    out.onset = lerp(a.onset, b.onset)
    out.rmsL = lerp(a.rmsL, b.rmsL)
    out.rmsR = lerp(a.rmsR, b.rmsR)

    out.subBass = bandMean(out.spectrum, 0, 10)
    out.vocal = bandMean(out.spectrum, 26, 49)
    out.energy = (out.subBass * 0.25f + out.bass * 0.30f + out.mid * 0.28f + out.high * 0.17f).coerceIn(0f, 1f)
    out.centroid = if (magSum > 1e-4f) (weightedFreq / magSum).coerceIn(0f, 1f) else 0.35f

    val rmsDiff = abs(out.rmsL - out.rmsR)
    val rmsSum = out.rmsL + out.rmsR
    out.stereoWidth = if (a.stereoValid || b.stereoValid) {
      (0.32f + if (rmsSum > 1e-4f) rmsDiff / rmsSum else 0f).coerceIn(0f, 1f)
    } else {
      0.18f
    }

    // Reconstruct phase-coherent stereo waveforms so Scope & Warp stay expressive remotely.
    val p: Double
    synchronized(lock) {
      phaseAccum += dt.toDouble() * (4.5 + out.energy * 6.0)
      p = phaseAccum
    }
    val ampL = max(0.02f, out.rmsL * 0.85f).toDouble()
    val ampR = max(0.02f, out.rmsR * 0.85f).toDouble()
    val stereoPhase = 0.55 + out.stereoWidth * 0.9
    val count = VisualizerConstants.WAVEFORM_SAMPLES
    for (i in 0 until count) {
      val u = (i.toDouble() / count) * PI * 2.0
      val wL =
        sin(u * 2.0 + p) * (0.45 + 0.45 * out.bass) +
        sin(u * 5.0 - p * 1.4) * (0.25 + 0.35 * out.mid) +
        sin(u * 11.0 + p * 2.3) * (0.12 + 0.28 * out.high)
      val wR =
        sin(u * 2.0 + p + stereoPhase) * (0.45 + 0.45 * out.bass) +
        sin(u * 5.0 - p * 1.4 - stereoPhase * 0.7) * (0.25 + 0.35 * out.mid) +
        cos(u * 11.0 + p * 2.1) * (0.12 + 0.28 * out.high)
      out.waveformL[i] = (wL * ampL).toFloat().coerceIn(-1f, 1f)
      out.waveformR[i] = (wR * ampR).toFloat().coerceIn(-1f, 1f)
    }
    return true
  }
}

/**
 * Shared process-wide bridge between `AudioEngineModule.pushRemoteVisualizerFrame` and
 * `VisualizerView`'s GL thread so remote telemetry arrives with zero JS per-frame round-trips.
 */
internal object RemoteVisualizerBus {
  val buffer = RemoteTelemetryBuffer()

  fun push(bytes: ByteArray, localNowMs: Long = System.currentTimeMillis()): Boolean =
    buffer.push(bytes, localNowMs)

  fun pushBase64(base64: String, localNowMs: Long = System.currentTimeMillis()): Boolean {
    val bytes = Base64Codec.decode(base64) ?: return false
    return buffer.push(bytes, localNowMs)
  }

  fun sample(
    serverNowMs: Double,
    dtSec: Float,
    out: VisualizerFrame,
    localNowMs: Long = System.currentTimeMillis(),
  ): Boolean = buffer.sample(serverNowMs, dtSec, out, localNowMs)

  fun clear() = buffer.clear()
}

// ---------------------------------------------------------------------------
// Pure-Kotlin RFC 4648 Base64 Codec (works across all Android API levels & JVM tests)
// ---------------------------------------------------------------------------

internal object Base64Codec {
  private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  private val DECODE_TABLE = IntArray(128) { -1 }.apply {
    for (i in ALPHABET.indices) this[ALPHABET[i].code] = i
    this['-'.code] = 62
    this['_'.code] = 63
  }

  fun encode(bytes: ByteArray): String {
    if (bytes.isEmpty()) return ""
    val sb = StringBuilder(((bytes.size + 2) / 3) * 4)
    var i = 0
    while (i < bytes.size) {
      val b0 = bytes[i].toInt() and 0xFF
      val hasB1 = i + 1 < bytes.size
      val hasB2 = i + 2 < bytes.size
      val b1 = if (hasB1) bytes[i + 1].toInt() and 0xFF else 0
      val b2 = if (hasB2) bytes[i + 2].toInt() and 0xFF else 0
      val triple = (b0 shl 16) or (b1 shl 8) or b2
      sb.append(ALPHABET[(triple ushr 18) and 0x3F])
      sb.append(ALPHABET[(triple ushr 12) and 0x3F])
      sb.append(if (hasB1) ALPHABET[(triple ushr 6) and 0x3F] else '=')
      sb.append(if (hasB2) ALPHABET[triple and 0x3F] else '=')
      i += 3
    }
    return sb.toString()
  }

  fun decode(input: String): ByteArray? {
    val clean = StringBuilder(input.length)
    for (ch in input) {
      if (!ch.isWhitespace()) clean.append(ch)
    }
    if (clean.isEmpty()) return ByteArray(0)
    // Accept unpadded base64 cleanly.
    while (clean.length % 4 != 0) {
      if (clean.length % 4 == 1) return null
      clean.append('=')
    }
    val len = clean.length
    var padding = 0
    if (clean[len - 1] == '=') padding++
    if (clean[len - 2] == '=') padding++
    val outLen = (len / 4) * 3 - padding
    if (outLen < 0) return null
    val out = ByteArray(outLen)
    var outIdx = 0
    var i = 0
    while (i < len) {
      val c0 = decodeChar(clean[i])
      val c1 = decodeChar(clean[i + 1])
      val p2 = clean[i + 2] == '='
      val p3 = clean[i + 3] == '='
      val c2 = if (p2) 0 else decodeChar(clean[i + 2])
      val c3 = if (p3) 0 else decodeChar(clean[i + 3])
      if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null
      val triple = (c0 shl 18) or (c1 shl 12) or (c2 shl 6) or c3
      if (outIdx < outLen) out[outIdx++] = ((triple ushr 16) and 0xFF).toByte()
      if (!p2 && outIdx < outLen) out[outIdx++] = ((triple ushr 8) and 0xFF).toByte()
      if (!p3 && outIdx < outLen) out[outIdx++] = (triple and 0xFF).toByte()
      i += 4
    }
    return out
  }

  private fun decodeChar(ch: Char): Int {
    val code = ch.code
    return if (code in 0..127) DECODE_TABLE[code] else -1
  }
}

// ---------------------------------------------------------------------------
// Pure-Kotlin ThumbHash Decoder & Cover Palette Extractor
// ---------------------------------------------------------------------------

internal data class DecodedRgbaImage(
  val width: Int,
  val height: Int,
  val rgba: ByteArray,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is DecodedRgbaImage) return false
    return width == other.width && height == other.height && rgba.contentEquals(other.rgba)
  }

  override fun hashCode(): Int {
    var result = width
    result = 31 * result + height
    result = 31 * result + rgba.contentHashCode()
    return result
  }
}

/**
 * Decodes a base64 ThumbHash string to straight top-down RGBA8 pixels (Evan Wallace reference DCT).
 */
internal fun decodeThumbHashRgba(base64: String): DecodedRgbaImage? {
  val trimmed = base64.trim()
  if (trimmed.length !in 8..44) return null
  val bytes = Base64Codec.decode(trimmed) ?: return null
  if (bytes.size < 5) return null

  val b0 = bytes[0].toInt() and 0xFF
  val b1 = bytes[1].toInt() and 0xFF
  val b2 = bytes[2].toInt() and 0xFF
  val b3 = bytes[3].toInt() and 0xFF
  val b4 = bytes[4].toInt() and 0xFF
  val header24 = b0 or (b1 shl 8) or (b2 shl 16)
  val header16 = b3 or (b4 shl 8)

  val hasAlpha = (header24 and 0x800000) != 0
  val isLandscape = (header16 and 0x8000) != 0
  val longSide = if (hasAlpha) 5 else 7
  val shortSide = header16 and 7
  if (shortSide !in 1..longSide) return null

  val lxRaw = if (isLandscape) longSide else shortSide
  val lyRaw = if (isLandscape) shortSide else longSide
  val ratio = lxRaw.toDouble() / lyRaw.toDouble()
  val width = (if (ratio > 1.0) 32.0 else 32.0 * ratio).roundToInt().coerceAtLeast(1)
  val height = (if (ratio > 1.0) 32.0 / ratio else 32.0).roundToInt().coerceAtLeast(1)

  val lx = max(3, lxRaw)
  val ly = max(3, lyRaw)
  val lumaFreqs = thumbHashFrequencies(lx, ly)
  val chromaFreqs = thumbHashFrequencies(3, 3)
  val alphaFreqs = if (hasAlpha) thumbHashFrequencies(5, 5) else emptyList()

  val offset = if (hasAlpha) 6 else 5
  val acCount = lumaFreqs.size + 2 * chromaFreqs.size + alphaFreqs.size
  if (bytes.size != offset + (acCount + 1) / 2) return null

  var nibbleIndex = 0
  fun readCoefficients(count: Int, scale: Double): DoubleArray = DoubleArray(count) {
    val packed = bytes[offset + (nibbleIndex ushr 1)].toInt() and 0xFF
    val nibble = (packed ushr ((nibbleIndex and 1) shl 2)) and 15
    nibbleIndex++
    (nibble / 7.5 - 1.0) * scale
  }

  val lDc = (header24 and 63) / 63.0
  val pDc = ((header24 ushr 6) and 63) / 31.5 - 1.0
  val qDc = ((header24 ushr 12) and 63) / 31.5 - 1.0
  val b5 = if (hasAlpha) bytes[5].toInt() and 0xFF else 0
  val aDc = if (hasAlpha) (b5 and 15) / 15.0 else 1.0
  val lAc = readCoefficients(lumaFreqs.size, ((header24 ushr 18) and 31) / 31.0)
  val pAc = readCoefficients(chromaFreqs.size, ((header16 ushr 3) and 63) / 63.0 * 1.25)
  val qAc = readCoefficients(chromaFreqs.size, ((header16 ushr 9) and 63) / 63.0 * 1.25)
  val aAc = if (hasAlpha) readCoefficients(alphaFreqs.size, (b5 ushr 4) / 15.0) else DoubleArray(0)

  val xCount = max(lx, if (hasAlpha) 5 else 3)
  val yCount = max(ly, if (hasAlpha) 5 else 3)
  val fx = thumbHashCosineTable(width, xCount, 1.0)
  val fy = thumbHashCosineTable(height, yCount, 2.0)

  val rgba = ByteArray(width * height * 4)
  var idx = 0
  for (y in 0 until height) {
    val yBasis = fy[y]
    for (x in 0 until width) {
      val xBasis = fx[x]
      var l = lDc
      var p = pDc
      var q = qDc
      var a = aDc
      for (i in lumaFreqs.indices) {
        val f = lumaFreqs[i]
        l += lAc[i] * xBasis[f.first] * yBasis[f.second]
      }
      for (i in chromaFreqs.indices) {
        val f = chromaFreqs[i]
        val basis = xBasis[f.first] * yBasis[f.second]
        p += pAc[i] * basis
        q += qAc[i] * basis
      }
      for (i in alphaFreqs.indices) {
        val f = alphaFreqs[i]
        a += aAc[i] * xBasis[f.first] * yBasis[f.second]
      }
      val b = l - (2.0 / 3.0) * p
      val r = (3.0 * l - b + q) / 2.0
      val g = r - q
      rgba[idx] = thumbHashByte(r)
      rgba[idx + 1] = thumbHashByte(g)
      rgba[idx + 2] = thumbHashByte(b)
      rgba[idx + 3] = thumbHashByte(a)
      idx += 4
    }
  }
  return DecodedRgbaImage(width, height, rgba)
}

private fun thumbHashFrequencies(nx: Int, ny: Int): List<Pair<Int, Int>> {
  val list = ArrayList<Pair<Int, Int>>(nx * ny)
  for (y in 0 until ny) {
    var x = if (y == 0) 1 else 0
    while (x * ny < nx * (ny - y)) {
      list.add(x to y)
      x++
    }
  }
  return list
}

private fun thumbHashCosineTable(size: Int, count: Int, scale: Double): Array<DoubleArray> =
  Array(size) { pixel ->
    val angle = PI / size * (pixel + 0.5)
    DoubleArray(count) { c -> cos(angle * c) * scale }
  }

private fun thumbHashByte(value: Double): Byte =
  (max(0.0, 255.0 * min(1.0, value))).toInt().toByte()

internal fun hexToRgb01(hex: String?): RgbColor? {
  if (hex.isNullOrBlank()) return null
  val clean = hex.trim().removePrefix("#")
  if (!HEX6_REGEX.matches(clean)) return null
  val r = clean.substring(0, 2).toInt(16) / 255f
  val g = clean.substring(2, 4).toInt(16) / 255f
  val b = clean.substring(4, 6).toInt(16) / 255f
  return RgbColor(r, g, b)
}

private class ColorBucket(var r: Float, var g: Float, var b: Float, var w: Float)
private data class PaletteCandidate(val h: Float, val s: Float, val l: Float, val score: Float)

private fun rgbToHsl(r: Float, g: Float, b: Float): Triple<Float, Float, Float> {
  val maxC = maxOf(r, g, b)
  val minC = minOf(r, g, b)
  val l = (maxC + minC) * 0.5f
  if (maxC == minC) return Triple(0f, 0f, l)
  val d = maxC - minC
  val s = if (l > 0.5f) d / (2f - maxC - minC) else d / (maxC + minC)
  val h = when (maxC) {
    r -> (g - b) / d + if (g < b) 6f else 0f
    g -> (b - r) / d + 2f
    else -> (r - g) / d + 4f
  }
  return Triple(h / 6f, s, l)
}

private fun hslToRgb(h: Float, s: Float, l: Float): RgbColor {
  val hue = ((h % 1f) + 1f) % 1f
  if (s == 0f) return RgbColor(l, l, l)
  val q = if (l < 0.5f) l * (1f + s) else l + s - l * s
  val p = 2f * l - q
  fun f(t: Float): Float {
    var x = t
    if (x < 0f) x += 1f
    if (x > 1f) x -= 1f
    return when {
      x < 1f / 6f -> p + (q - p) * 6f * x
      x < 0.5f -> q
      x < 2f / 3f -> p + (q - p) * (2f / 3f - x) * 6f
      else -> p
    }
  }
  return RgbColor(
    f(hue + 1f / 3f).coerceIn(0f, 1f),
    f(hue).coerceIn(0f, 1f),
    f(hue - 1f / 3f).coerceIn(0f, 1f),
  )
}

private fun hueDistance(a: Float, b: Float): Float {
  val d = abs(a - b)
  return if (d > 0.5f) 1f - d else d
}

/**
 * Extracts a 4-color cover-themed visualizer palette (ground, primary, secondary, accent)
 * directly from RGBA8 pixels (ThumbHash or downscaled cover) or a fallback hex color, matching
 * `packages/visualizers/src/palette.ts`.
 */
internal fun extractVisualizerPalette(
  rgba: ByteArray? = null,
  fallbackHex: String? = null,
): VisualizerPalette {
  val buckets = HashMap<Int, ColorBucket>()

  if (rgba != null && rgba.size >= 4) {
    var i = 0
    while (i + 3 < rgba.size) {
      val a = (rgba[i + 3].toInt() and 0xFF) / 255f
      if (a >= 0.25f) {
        val r = (rgba[i].toInt() and 0xFF) / 255f
        val g = (rgba[i + 1].toInt() and 0xFF) / 255f
        val b = (rgba[i + 2].toInt() and 0xFF) / 255f
        val (h, s, l) = rgbToHsl(r, g, b)
        val hBin = min(23, floor(h * 24f).toInt())
        val lBin = when {
          l < 0.3f -> 0
          l < 0.7f -> 1
          else -> 2
        }
        val key = hBin * 3 + lBin
        val weight = a * (0.35f + s * 1.65f)
        val existing = buckets[key]
        if (existing != null) {
          existing.r += r * weight
          existing.g += g * weight
          existing.b += b * weight
          existing.w += weight
        } else {
          buckets[key] = ColorBucket(r * weight, g * weight, b * weight, weight)
        }
      }
      i += 4
    }
  }

  val candidates = ArrayList<PaletteCandidate>(buckets.size)
  for (b in buckets.values) {
    val r = b.r / b.w
    val g = b.g / b.w
    val bl = b.b / b.w
    val (h, s, l) = rgbToHsl(r, g, bl)
    val midBias = 1f - abs(l - 0.52f) * 1.15f
    val score = b.w * (0.25f + s * 1.9f) * max(0.2f, midBias)
    candidates.add(PaletteCandidate(h, s, l, score))
  }
  candidates.sortByDescending { it.score }

  if (candidates.isEmpty()) {
    val seedRgb = hexToRgb01(fallbackHex) ?: return DEFAULT_VISUALIZER_PALETTE
    val (h, s, _) = rgbToHsl(seedRgb.r, seedRgb.g, seedRgb.b)
    val sat = max(s, 0.42f)
    return VisualizerPalette(
      ground = hslToRgb(h, min(sat * 0.75f, 0.55f), 0.10f),
      primary = hslToRgb(h, (sat * 1.05f).coerceIn(0f, 1f), 0.42f),
      secondary = hslToRgb(h + 0.11f, (sat * 1.1f).coerceIn(0f, 1f), 0.54f),
      accent = hslToRgb(h - 0.08f, max(sat, 0.65f), 0.72f),
    )
  }

  val best = candidates[0]
  val second = candidates.firstOrNull { hueDistance(it.h, best.h) >= 0.09f && it.s >= 0.16f }
    ?: PaletteCandidate(
      h = (best.h + 0.14f) % 1f,
      s = max(best.s, 0.48f),
      l = (best.l + 0.08f).coerceIn(0f, 1f),
      score = 0f,
    )
  val third = candidates.firstOrNull {
    hueDistance(it.h, best.h) >= 0.07f && hueDistance(it.h, second.h) >= 0.07f && it.s >= 0.18f
  } ?: PaletteCandidate(
    h = (second.h + 0.16f) % 1f,
    s = maxOf(best.s, second.s, 0.62f),
    l = 0.72f,
    score = 0f,
  )

  val baseSat = max(best.s, 0.22f)
  return VisualizerPalette(
    ground = hslToRgb(best.h, (baseSat * 0.75f).coerceIn(0f, 1f), 0.09f),
    primary = hslToRgb(best.h, max(best.s * 1.15f, 0.34f).coerceIn(0f, 1f), best.l.coerceIn(0.32f, 0.52f)),
    secondary = hslToRgb(second.h, max(second.s * 1.2f, 0.44f).coerceIn(0f, 1f), second.l.coerceIn(0.44f, 0.62f)),
    accent = hslToRgb(third.h, max(third.s * 1.2f, 0.58f).coerceIn(0f, 1f), third.l.coerceIn(0.64f, 0.80f)),
  )
}

internal fun paletteToFloatArray(palette: VisualizerPalette, out: FloatArray, offset: Int = 0) {
  out[offset] = palette.ground.r
  out[offset + 1] = palette.ground.g
  out[offset + 2] = palette.ground.b
  out[offset + 3] = 1f
  out[offset + 4] = palette.primary.r
  out[offset + 5] = palette.primary.g
  out[offset + 6] = palette.primary.b
  out[offset + 7] = 1f
  out[offset + 8] = palette.secondary.r
  out[offset + 9] = palette.secondary.g
  out[offset + 10] = palette.secondary.b
  out[offset + 11] = 1f
  out[offset + 12] = palette.accent.r
  out[offset + 13] = palette.accent.g
  out[offset + 14] = palette.accent.b
  out[offset + 15] = 1f
}

/**
 * Parses the `palette` view prop in any JS shape:
 * - 4 hex strings (`["#...", "#...", "#...", "#..."]`)
 * - 12 RGB or 16 RGBA floats (`[r0,g0,b0, ...]`)
 * - 4 RGB tuples (`[[r,g,b], ...]`)
 * - Object `{ ground, primary, secondary, accent }`
 * - Single fallback hex string (`"#..."`)
 */
internal fun parsePaletteProp(value: Any?): VisualizerPalette? {
  if (value == null) return null
  if (value is String) {
    return hexToRgb01(value)?.let { extractVisualizerPalette(null, value) }
  }
  if (value is Map<*, *>) {
    val g = parseRgbEntry(value["ground"]) ?: return null
    val p = parseRgbEntry(value["primary"]) ?: return null
    val s = parseRgbEntry(value["secondary"]) ?: return null
    val a = parseRgbEntry(value["accent"]) ?: return null
    return VisualizerPalette(g, p, s, a)
  }
  if (value is List<*>) {
    if (value.size == 4) {
      val c0 = parseRgbEntry(value[0])
      val c1 = parseRgbEntry(value[1])
      val c2 = parseRgbEntry(value[2])
      val c3 = parseRgbEntry(value[3])
      if (c0 != null && c1 != null && c2 != null && c3 != null) {
        return VisualizerPalette(c0, c1, c2, c3)
      }
    }
    if (value.size == 12 || value.size == 16) {
      val nums = FloatArray(value.size)
      for (i in value.indices) {
        nums[i] = (value[i] as? Number)?.toFloat() ?: return null
      }
      val scale = if (nums.any { it > 1f }) 1f / 255f else 1f
      val stride = value.size / 4
      return VisualizerPalette(
        ground = RgbColor((nums[0] * scale).coerceIn(0f, 1f), (nums[1] * scale).coerceIn(0f, 1f), (nums[2] * scale).coerceIn(0f, 1f)),
        primary = RgbColor((nums[stride] * scale).coerceIn(0f, 1f), (nums[stride + 1] * scale).coerceIn(0f, 1f), (nums[stride + 2] * scale).coerceIn(0f, 1f)),
        secondary = RgbColor((nums[stride * 2] * scale).coerceIn(0f, 1f), (nums[stride * 2 + 1] * scale).coerceIn(0f, 1f), (nums[stride * 2 + 2] * scale).coerceIn(0f, 1f)),
        accent = RgbColor((nums[stride * 3] * scale).coerceIn(0f, 1f), (nums[stride * 3 + 1] * scale).coerceIn(0f, 1f), (nums[stride * 3 + 2] * scale).coerceIn(0f, 1f)),
      )
    }
  }
  return null
}

private fun parseRgbEntry(entry: Any?): RgbColor? {
  if (entry is String) return hexToRgb01(entry)
  if (entry is List<*> && entry.size >= 3) {
    val r = (entry[0] as? Number)?.toFloat() ?: return null
    val g = (entry[1] as? Number)?.toFloat() ?: return null
    val b = (entry[2] as? Number)?.toFloat() ?: return null
    val scale = if (r > 1f || g > 1f || b > 1f) 1f / 255f else 1f
    return RgbColor((r * scale).coerceIn(0f, 1f), (g * scale).coerceIn(0f, 1f), (b * scale).coerceIn(0f, 1f))
  }
  return null
}

/**
 * Classifies Android `OrientationEventListener` degrees (0..359) into `"landscape"` or `"portrait"`
 * with ±25° capture zones around 90°/270° vs 0° and a dead-band holding `current` in between.
 */
internal fun classifyOrientationDegrees(degrees: Int, current: String?): String? {
  if (degrees < 0) return current
  val d = ((degrees % 360) + 360) % 360
  return when {
    d in 65..115 || d in 245..295 -> "landscape"
    d <= 25 || d >= 335 -> "portrait"
    else -> current
  }
}
