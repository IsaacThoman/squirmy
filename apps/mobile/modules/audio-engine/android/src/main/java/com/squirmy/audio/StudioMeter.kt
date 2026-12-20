package com.squirmy.audio

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.log10
import kotlin.math.max

/**
 * Studio Scope at the sink input, before Media3 gain, EQ and limiting. Sum K-weighted
 * stereo power over a sliding 400 ms and measure inter-sample peaks with the same
 * windowed sinc kernels as PeakLimiter.
 */
internal class StudioMeter(val rate: Int) {
  private val shelf = WeightingStage(rate, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585)
  private val highPass = WeightingStage(rate, 1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621)
  private val power = DoubleArray(max(1, rate * 4 / 10))
  private var index = 0
  private var sum = 0.0
  private var full = false
  private val kernels = truePeakKernels(8)
  private val samples = FloatArray(32)
  private var cursor = 0
  private val peaks = DoubleArray(ceil(rate * 0.4 / SpectrumMeter.HOP).toInt())
  private var lastPeak = 0

  fun append(left: Float, right: Float) {
    val l = highPass.process(shelf.process(left.toDouble(), 0), 0)
    val r = highPass.process(shelf.process(right.toDouble(), 1), 1)
    val energy = l * l + r * r
    sum += energy - power[index]
    power[index] = energy
    if (++index == power.size) {
      index = 0
      full = true
    }

    samples[cursor] = left
    samples[cursor + 1] = right
    cursor = (cursor + 2) and 31
    var peak = max(peaks[lastPeak], max(abs(left), abs(right)).toDouble())
    for (phase in kernels.indices) {
      var valueL = 0.0
      var valueR = 0.0
      val kernel = kernels[phase]
      for (tap in kernel.indices) {
        val i = (cursor + tap * 2) and 31
        valueL += samples[i] * kernel[tap]
        valueR += samples[i + 1] * kernel[tap]
      }
      peak = max(peak, max(abs(valueL), abs(valueR)))
    }
    peaks[lastPeak] = peak
  }

  /** Called once per FFT hop. */
  fun read(frame: VisualizerFrame) {
    if (full) {
      frame.studio = true
      frame.lufs = (-0.691 + 10 * log10(max(1e-12, sum / power.size))).toFloat()
      frame.peakDb = (20 * log10(max(1e-6, peaks.max()))).toFloat()
    }
    lastPeak = (lastPeak + 1) % peaks.size
    peaks[lastPeak] = 0.0
  }
}

/** ITU-R BS.1770 Annex 1, Tables 1 and 2, resampled as in VisualizerFrame.swift. */
private class WeightingStage(rate: Int, b0: Double, b1: Double, b2: Double, a1: Double, a2: Double) {
  private val t = (48_000.0 - rate) / (48_000.0 + rate)
  private val t2 = t * t
  private val denominator = 1 + a1 * t + a2 * t2
  private val c0 = (b0 + b1 * t + b2 * t2) / denominator
  private val c1 = (2 * t * (b0 + b2) + b1 * (1 + t2)) / denominator
  private val c2 = (b0 * t2 + b1 * t + b2) / denominator
  private val d1 = (2 * t * (1 + a2) + a1 * (1 + t2)) / denominator
  private val d2 = (t2 + a1 * t + a2) / denominator
  private val z1 = DoubleArray(2)
  private val z2 = DoubleArray(2)

  fun process(input: Double, channel: Int): Double {
    val output = input * c0 + z1[channel]
    z1[channel] = input * c1 - output * d1 + z2[channel]
    z2[channel] = input * c2 - output * d2
    return output
  }
}
