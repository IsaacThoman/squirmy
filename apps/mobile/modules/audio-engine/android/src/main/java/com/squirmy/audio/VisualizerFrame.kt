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

  /** Local and remote renderers use the same 32 peaks as the wire format. */
  fun bandPair(index: Int) = max(bands[2 * index], bands[2 * index + 1])

  /** Same wire summary as the Apple meter. PCM stays on device. */
  fun summary(): List<Double> = List(32) { bandPair(it).toDouble() } +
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

/** As on Apple, ease only the displayed audio. Liquid, scene changes and seeks use raw levels. */
internal fun smoothVisualizerAudio(u: FloatArray, previous: FloatArray?) {
  if (previous == null || u[29] <= 0f || u[29] != previous[29]) return
  val dt = u[2] - previous[2]
  if (!(dt > 0f && dt <= 0.25f)) return
  val attack = exp(-dt / 0.025f)
  val release = exp(-dt / 0.12f)
  for (i in 20 until 64) {
    if (i in 27..31) continue
    val value = u[i]
    u[i] = value + (previous[i] - value) * (if (value > previous[i]) attack else release)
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

/** Expire a stalled publisher even if a socket disconnect races a player transition. */
internal object RemoteVisualizer {
  private var time = 0L
  private var latest: VisualizerFrame? = null

  @Synchronized fun set(values: List<Double>?) {
    latest = VisualizerFrame.remote(values)
    time = System.nanoTime()
  }

  @Synchronized fun frame(nanos: Long) = if (nanos - time < 500_000_000L) latest else null
}
