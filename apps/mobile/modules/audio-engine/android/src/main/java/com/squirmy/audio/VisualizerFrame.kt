package com.squirmy.audio

import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sqrt

/** A single hop of SpectrumMeter's optional detail, on the same clock as the playing bars. */
internal class VisualizerFrame {
  val bands = FloatArray(64)
  var onset = 0f
  var leftRms = 0f
  var rightRms = 0f
  var width = 0f
  var centroid = 0f

  private fun peak(from: Int, end: Int): Float {
    var value = 0f
    for (i in from until end) value = max(value, bands[i])
    return value
  }

  val sub get() = peak(0, 11)
  val bass get() = peak(11, 24)
  val mid get() = peak(24, 45)
  val vocal get() = peak(26, 49)
  val high get() = peak(45, 64)

  /** Crossfading decks contribute in proportion to the volume at the output. */
  fun mix(frame: VisualizerFrame, volume: Float) {
    for (i in bands.indices) bands[i] = max(bands[i], frame.bands[i] * volume)
    onset = max(onset, frame.onset * volume)
    leftRms = max(leftRms, frame.leftRms * volume)
    rightRms = max(rightRms, frame.rightRms * volume)
    width = max(width, frame.width * volume)
    centroid = max(centroid, frame.centroid * volume)
  }

  /** Same wire summary as the Apple meter. PCM stays on device. */
  fun summary(): List<Double> = List(32) { max(bands[it * 2], bands[it * 2 + 1]).toDouble() } +
    listOf(bass, mid, high, onset, leftRms, rightRms, width, centroid).map { it.toDouble() }

  companion object {
    fun remote(values: List<Double>?): VisualizerFrame? {
      if (values == null || values.size != 40 || values.any { it !in 0.0..1.0 }) return null
      return VisualizerFrame().apply {
        for (i in bands.indices) bands[i] = values[i / 2].toFloat()
        onset = values[35].toFloat()
        leftRms = values[36].toFloat()
        rightRms = values[37].toFloat()
        width = values[38].toFloat()
        centroid = values[39].toFloat()
      }
    }
  }
}

/** Each display-only trail follows the new row before it, with twice the response time. */
internal fun smoothVisualizerAudio(u: FloatArray, previous: FloatArray?) {
  val dt = if (previous == null) 0f else u[2] - previous[2]
  val sameScene = previous != null && u[29] > 0f && u[29] == previous[29]
  if (!sameScene || !(dt > 0f && dt <= 0.25f)) {
    // A paused redraw can change the shade or levels without moving the scene.
    u[7] = if (sameScene && dt == 0f) previous[7] else 0f
    for (i in 96 until 288) u[i] = u[i - 64]
    return
  }
  val attack = exp(-dt / 0.025f)
  val release = exp(-dt / 0.12f)
  for (i in 20 until 27) {
    val value = u[i]
    u[i] = value + (previous[i] - value) * (if (value > previous[i]) attack else release)
  }
  u[7] = previous[7] + dt * (0.75f * u[21] + 0.5f * u[24])

  val rise = exp(-dt / 0.012f)
  val fall = exp(-dt / 0.085f)
  val medium = exp(-dt / 0.17f)
  val slow = exp(-dt / 0.34f)
  for (i in 32 until 96) {
    val value = u[i]
    val live = value + (previous[i] - value) * (if (value > previous[i]) rise else fall)
    val first = live + (previous[i + 64] - live) * fall
    val second = first + (previous[i + 128] - first) * medium
    u[i] = live
    u[i + 64] = first
    u[i + 128] = second
    u[i + 192] = second + (previous[i + 192] - second) * slow
  }
}

/** Reuse the bars' FFT. Only the last 256 stereo pairs of each hop are needed for the stereo summary. */
internal class VisualizerAnalyzer {
  private val stereo = FloatArray(512)
  private var ceiling = -50f
  private val previous = FloatArray(64)
  private val edges = DoubleArray(65) { 20 * 800.0.pow(it / 64.0) }

  fun append(input: FloatArray, frame: Int, index: Int) {
    val offset = (index and 255) * 2
    stereo[offset] = input[2 * frame]
    stereo[offset + 1] = input[2 * frame + 1]
  }

  fun measure(real: DoubleArray, imaginary: DoubleArray, sampleRate: Int): VisualizerFrame {
    val binHz = sampleRate.toDouble() / SpectrumMeter.WINDOW
    val scale = 1.0 / (SpectrumMeter.WINDOW * SpectrumMeter.WINDOW)
    val frame = VisualizerFrame()
    ceiling = max(-50f, ceiling - 3f * SpectrumMeter.HOP / sampleRate)
    var weight = 0f
    for (i in frame.bands.indices) {
      val from = max(1, (edges[i] / binHz).toInt())
      val to = min(SpectrumMeter.WINDOW / 2, ceil(edges[i + 1] / binHz).toInt())
      var power = 0.0
      for (bin in from until to) power += real[bin] * real[bin] + imaginary[bin] * imaginary[bin]
      val magnitude = sqrt(power * scale).toFloat()
      frame.centroid += magnitude * i / 63
      weight += magnitude
      frame.bands[i] = (10 * log10(power * scale + 1e-12)).toFloat()
      ceiling = max(ceiling, frame.bands[i])
    }
    frame.centroid /= max(weight, 1e-8f)
    for (i in frame.bands.indices) {
      val value = max(0f, 1 + (frame.bands[i] - ceiling) / 48)
      frame.onset += max(0f, value - previous[i])
      frame.bands[i] = value
      previous[i] = value
    }
    frame.onset = min(1f, frame.onset / 5)
    var side = 0f
    var mid = 0f
    for (i in stereo.indices step 2) {
      val l = stereo[i]
      val r = stereo[i + 1]
      side += (l - r) * (l - r)
      mid += (l + r) * (l + r)
      frame.leftRms += l * l
      frame.rightRms += r * r
    }
    frame.leftRms = min(1f, sqrt(frame.leftRms / 256))
    frame.rightRms = min(1f, sqrt(frame.rightRms / 256))
    frame.width = sqrt(side / max(1e-10f, mid + side))
    return frame
  }
}

/** Holds either a pre-computed `SVIS` v1 binary envelope + precision PLL sync anchor
 * or a legacy live frame fallback. */
internal object RemoteVisualizer {
  private const val HEADER_BYTES = 16
  private const val MAGIC = 0x53495653
  private const val SLEW_SNAP_MS = 60.0
  private const val SLEW_TAU_SEC = 0.25

  private var time = 0L
  private var latest: VisualizerFrame? = null
  private var envelope = ByteArray(0)
  private var hopMs = 20.0
  private var strideBytes = 40
  private var frameCount = 0
  private var hasSync = false
  private var syncPosMs = 0.0
  private var syncNanos = 0L
  private var syncRate = 0.0
  private var slewMs = 0.0
  private var slewNanos = 0L

  @Synchronized fun set(values: List<Double>?) {
    latest = VisualizerFrame.remote(values)
    time = System.nanoTime()
  }

  @Synchronized fun setEnvelope(bytes: ByteArray?) {
    if (bytes == null || bytes.size < HEADER_BYTES) {
      envelope = ByteArray(0)
      frameCount = 0
      return
    }
    val magic = (bytes[0].toInt() and 0xff) or
      ((bytes[1].toInt() and 0xff) shl 8) or
      ((bytes[2].toInt() and 0xff) shl 16) or
      ((bytes[3].toInt() and 0xff) shl 24)
    val version = bytes[4].toInt() and 0xff
    val hop = bytes[5].toInt() and 0xff
    val stride = bytes[6].toInt() and 0xff
    if (magic != MAGIC || version != 1 || hop <= 0 || stride < 40) {
      envelope = ByteArray(0)
      frameCount = 0
      return
    }
    envelope = bytes
    hopMs = hop.toDouble()
    strideBytes = stride
    frameCount = (bytes.size - HEADER_BYTES) / stride
  }

  @Synchronized fun setSync(positionMs: Double?, anchorMs: Double?, rate: Double?) {
    if (positionMs == null || anchorMs == null || rate == null) {
      hasSync = false
      slewMs = 0.0
      return
    }
    val nowNanos = System.nanoTime()
    val ageMs = max(0.0, System.currentTimeMillis() - anchorMs)
    val targetPos = positionMs + ageMs * rate
    if (hasSync && syncRate > 0.0 && rate > 0.0) {
      val current = predictedPosition(nowNanos)
      val error = current - targetPos
      if (kotlin.math.abs(error) < SLEW_SNAP_MS) {
        slewMs = error
        slewNanos = nowNanos
      } else {
        slewMs = 0.0
      }
    } else {
      slewMs = 0.0
    }
    syncPosMs = targetPos
    syncNanos = nowNanos
    syncRate = rate
    hasSync = true
  }

  @Synchronized fun frame(nanos: Long) = if (nanos - time < 500_000_000L) latest else null

  @Synchronized fun sample(nanos: Long, fallbackPositionMs: Double, offsetMs: Double): Pair<Double, VisualizerFrame?> {
    val pos = max(0.0, (if (hasSync) predictedPosition(nanos) else fallbackPositionMs) + offsetMs)
    if (frameCount > 0) {
      val sampled = sampleEnvelope(pos)
      if (sampled != null) return pos to sampled
    }
    return pos to if (nanos - time < 500_000_000L) latest else null
  }

  private fun predictedPosition(nanos: Long): Double {
    val dtMs = max(0.0, (nanos - syncNanos) / 1e6)
    var pos = syncPosMs + dtMs * syncRate
    if (slewMs != 0.0) {
      val rem = slewMs * kotlin.math.exp(-max(0.0, (nanos - slewNanos) / 1e9) / SLEW_TAU_SEC)
      if (kotlin.math.abs(rem) < 0.25) slewMs = 0.0 else pos += rem
    }
    return pos
  }

  private fun sampleEnvelope(positionMs: Double): VisualizerFrame? {
    if (frameCount <= 0 || !positionMs.isFinite()) return null
    val exact = max(0.0, positionMs) / hopMs
    val maxIdx = frameCount - 1
    val i0 = min(maxIdx, exact.toInt())
    val i1 = min(maxIdx, i0 + 1)
    val alpha = (exact - i0).coerceIn(0.0, 1.0).toFloat()
    val inv = 1f - alpha
    val o0 = HEADER_BYTES + i0 * strideBytes
    val o1 = HEADER_BYTES + i1 * strideBytes
    if (o1 + 40 > envelope.size) return null
    val frame = VisualizerFrame()
    val scale = 1f / 255f
    for (i in 0 until 32) {
      val v = ((envelope[o0 + i].toInt() and 0xff) * inv + (envelope[o1 + i].toInt() and 0xff) * alpha) * scale
      frame.bands[i * 2] = v
      frame.bands[i * 2 + 1] = v
    }
    frame.onset = ((envelope[o0 + 35].toInt() and 0xff) * inv + (envelope[o1 + 35].toInt() and 0xff) * alpha) * scale
    frame.leftRms = ((envelope[o0 + 36].toInt() and 0xff) * inv + (envelope[o1 + 36].toInt() and 0xff) * alpha) * scale
    frame.rightRms = ((envelope[o0 + 37].toInt() and 0xff) * inv + (envelope[o1 + 37].toInt() and 0xff) * alpha) * scale
    frame.width = ((envelope[o0 + 38].toInt() and 0xff) * inv + (envelope[o1 + 38].toInt() and 0xff) * alpha) * scale
    frame.centroid = ((envelope[o0 + 39].toInt() and 0xff) * inv + (envelope[o1 + 39].toInt() and 0xff) * alpha) * scale
    return frame
  }
}
