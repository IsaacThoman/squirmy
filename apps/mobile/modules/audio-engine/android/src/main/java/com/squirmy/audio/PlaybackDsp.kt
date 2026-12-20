package com.squirmy.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.AudioProcessor.StreamMetadata
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sinh
import kotlin.math.sqrt

private fun linear(db: Double) = 10.0.pow(db / 20)

internal class TrackGain(initial: Double) {
  @Volatile var level = initial.coerceIn(0.0, 32.0)
}

/** Media3's integer PCM path: ReplayGain, EQ, then a linked-channel lookahead limiter. */
@UnstableApi
internal class PlaybackDsp : BaseAudioProcessor() {
  @Volatile var curve: EqualizerCurve? = null
  var trackGain: TrackGain? = null

  private var appliedCurve: EqualizerCurve? = null
  private var eq = Equalizer(null, 0, 0)
  private var previousEq: Equalizer? = null
  private var eqMix = 1.0
  private var gain = 1.0
  private var limiter = PeakLimiter(48000, 2)
  private var work = DoubleArray(0)

  override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
    return if (inputAudioFormat.encoding == C.ENCODING_PCM_16BIT) inputAudioFormat
    else AudioFormat.NOT_SET
  }

  override fun onFlush(streamMetadata: StreamMetadata) {
    if (inputAudioFormat == AudioFormat.NOT_SET) return
    appliedCurve = curve
    eq = Equalizer(appliedCurve, inputAudioFormat.sampleRate, inputAudioFormat.channelCount)
    previousEq = null
    eqMix = 1.0
    gain = trackGain?.level ?: 1.0
    limiter = PeakLimiter(inputAudioFormat.sampleRate, inputAudioFormat.channelCount)
  }

  override fun onReset() {
    work = DoubleArray(0)
  }

  override fun queueInput(inputBuffer: ByteBuffer) {
    val bytesPerFrame = inputAudioFormat.bytesPerFrame
    val frames = inputBuffer.remaining() / bytesPerFrame
    if (frames <= 0) return
    val channels = inputAudioFormat.channelCount
    val rate = inputAudioFormat.sampleRate
    val targetGain = trackGain?.level ?: 1.0
    val targetCurve = curve
    if (previousEq == null && appliedCurve != targetCurve) {
      previousEq = eq
      appliedCurve = targetCurve
      eq = Equalizer(targetCurve, rate, channels)
      eqMix = 0.0
    }
    val byteCount = frames * bytesPerFrame
    if (gain == 1.0 && targetGain == 1.0 && appliedCurve == null && targetCurve == null &&
      previousEq == null && limiter.isAtRest) {
      val pendingBytes = limiter.pendingFrames * bytesPerFrame
      val output = replaceOutputBuffer(pendingBytes + byteCount)
      if (pendingBytes > 0) limiter.drainAtUnityTo(output)
      val oldLimit = inputBuffer.limit()
      inputBuffer.limit(inputBuffer.position() + byteCount)
      output.put(inputBuffer)
      inputBuffer.limit(oldLimit)
      output.flip()
      return
    }
    val output = replaceOutputBuffer(byteCount)
    val totalSamples = frames * channels
    if (work.size < totalSamples) work = DoubleArray(totalSamples)
    val mixStep = 100.0 / rate
    var chunkMax = 0.0
    var pos = 0
    for (frameIndex in 0 until frames) {
      gain += (targetGain - gain).coerceIn(-mixStep, mixStep)
      val old = previousEq
      for (channel in 0 until channels) {
        val sample = inputBuffer.short / 32768.0 * gain
        val filtered = eq.process(sample, channel)
        val value = if (old == null) filtered
        else old.process(sample, channel) * (1.0 - eqMix) + filtered * eqMix
        work[pos++] = value
        val magnitude = abs(value)
        if (magnitude > chunkMax) chunkMax = magnitude
      }
      if (old != null) {
        eqMix = (eqMix + mixStep).coerceAtMost(1.0)
        if (eqMix == 1.0) previousEq = null
      }
    }
    limiter.processChunk(work, frames, chunkMax, output)
    output.flip()
  }

  // Media3's pipeline says the stream ended on each pass while the processor before this one has
  // ended: the lookahead's tail goes out the first time only, or the drain never ends.
  override fun onQueueEndOfStream() {
    if (limiter.pendingFrames == 0) return
    val output = replaceOutputBuffer(limiter.pendingFrames * inputAudioFormat.bytesPerFrame)
    limiter.flushTo(output)
    output.flip()
  }
}

internal class Equalizer(curve: EqualizerCurve?, rate: Int, channels: Int) {
  private val preamp = linear(curve?.preampDb?.takeIf { it.isFinite() }?.coerceIn(-24.0, 12.0) ?: 0.0)
  private val frequencies = List(10) { 31.25 * 2.0.pow(it) }.takeWhile { it < rate * 0.45 }
  private val filters = design(curve, rate)
  private val z1 = Array(channels) { DoubleArray(filters.size) }
  private val z2 = Array(channels) { DoubleArray(filters.size) }

  fun process(sample: Double, channel: Int): Double {
    var value = sample
    for (index in filters.indices) {
      val (b0, b1, b2, a1, a2) = filters[index]
      val out = b0 * value + z1[channel][index]
      z1[channel][index] = b1 * value - a1 * out + z2[channel][index]
      z2[channel][index] = b2 * value - a2 * out
      value = out
    }
    return value * preamp
  }

  /** Match the Apple engine's parametric RBJ biquads or 10-band octave solver. */
  private fun design(curve: EqualizerCurve?, rate: Int): List<DoubleArray> {
    if (curve == null || rate <= 0) return emptyList()
    if (curve.filters.isNotEmpty()) return designParametric(curve.filters, rate)
    val targets = frequencies.mapIndexed { index, _ -> curve.bandsDb.getOrNull(index)?.coerceIn(-12.0, 12.0) ?: 0.0 }
    if (targets.all { it == 0.0 }) return emptyList()
    val angles = frequencies.map { 2 * PI * it / rate }
    fun peaking(angle: Double, db: Double): DoubleArray {
      val a = 10.0.pow(db / 40)
      val alpha = sin(angle) * sinh(kotlin.math.ln(2.0) * 0.75 * angle / sin(angle))
      val a0 = 1 + alpha / a
      val b1 = -2 * cos(angle) / a0
      return doubleArrayOf((1 + alpha * a) / a0, b1, (1 - alpha * a) / a0, b1, (1 - alpha / a) / a0)
    }
    fun response(section: DoubleArray, angle: Double): Double {
      val (b0, b1, b2, a1, a2) = section
      val c1 = cos(angle)
      val c2 = cos(2 * angle)
      val num = b0 * b0 + b1 * b1 + b2 * b2 + 2 * (b0 * b1 + b1 * b2) * c1 + 2 * b0 * b2 * c2
      val den = 1 + a1 * a1 + a2 * a2 + 2 * (a1 + a1 * a2) * c1 + 2 * a2 * c2
      return 10 * log10(num / den)
    }
    val probes = angles.map { peaking(it, 6.0) }
    val interaction = angles.map { angle -> DoubleArray(angles.size) { response(probes[it], angle) / 6 } }
    var gains = solve(interaction, targets)
    repeat(12) {
      gains = gains.map { it.coerceIn(-24.0, 24.0) }
      val sections = angles.mapIndexed { index, angle -> peaking(angle, gains[index]) }
      val error = angles.mapIndexed { index, angle -> targets[index] - sections.sumOf { response(it, angle) } }
      if (error.all { abs(it) < 0.001 }) return sections
      gains = gains.zip(solve(interaction, error), Double::plus)
    }
    return angles.mapIndexed { index, angle -> peaking(angle, gains[index].coerceIn(-24.0, 24.0)) }
  }

  private fun designParametric(filters: List<ParametricFilter>, rate: Int): List<DoubleArray> {
    val nyquistLimit = rate * 0.49
    val sections = ArrayList<DoubleArray>(minOf(filters.size, 20))
    for (filter in filters) {
      if (sections.size >= 20) break
      if (!filter.frequencyHz.isFinite() || !filter.gainDb.isFinite() || !filter.q.isFinite()) continue
      if (filter.gainDb == 0.0 || filter.q <= 0.0 || filter.frequencyHz <= 0.0 || filter.frequencyHz >= nyquistLimit) continue
      val a = 10.0.pow(filter.gainDb / 40.0)
      val w0 = 2.0 * PI * filter.frequencyHz / rate
      val cosW0 = cos(w0)
      val sinW0 = sin(w0)
      val alpha = sinW0 / (2.0 * filter.q)
      val section = when (filter.type) {
        "peaking" -> {
          val a0 = 1.0 + alpha / a
          doubleArrayOf(
            (1.0 + alpha * a) / a0,
            (-2.0 * cosW0) / a0,
            (1.0 - alpha * a) / a0,
            (-2.0 * cosW0) / a0,
            (1.0 - alpha / a) / a0,
          )
        }
        "lowshelf" -> {
          val twoSqrtAAlpha = 2.0 * sqrt(a) * alpha
          val a0 = (a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha
          doubleArrayOf(
            (a * ((a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha)) / a0,
            (2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0)) / a0,
            (a * ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha)) / a0,
            (-2.0 * ((a - 1.0) + (a + 1.0) * cosW0)) / a0,
            ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha) / a0,
          )
        }
        "highshelf" -> {
          val twoSqrtAAlpha = 2.0 * sqrt(a) * alpha
          val a0 = (a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha
          doubleArrayOf(
            (a * ((a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha)) / a0,
            (-2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0)) / a0,
            (a * ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha)) / a0,
            (2.0 * ((a - 1.0) - (a + 1.0) * cosW0)) / a0,
            ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha) / a0,
          )
        }
        else -> continue
      }
      sections.add(section)
    }
    return sections
  }

  private fun solve(matrix: List<DoubleArray>, vector: List<Double>): List<Double> {
    val a = matrix.map { it.copyOf() }.toTypedArray()
    val b = vector.toDoubleArray()
    for (column in b.indices) {
      val pivot = (column until b.size).maxBy { abs(a[it][column]) }
      if (abs(a[pivot][column]) < 1e-12) return vector
      val row = a[column]
      a[column] = a[pivot]
      a[pivot] = row
      val value = b[column]
      b[column] = b[pivot]
      b[pivot] = value
      for (below in column + 1 until b.size) {
        val scale = a[below][column] / a[column][column]
        for (index in column until b.size) a[below][index] -= scale * a[column][index]
        b[below] -= scale * b[column]
      }
    }
    val solution = DoubleArray(b.size)
    for (row in b.indices.reversed()) {
      var value = b[row]
      for (column in row + 1 until b.size) value -= a[row][column] * solution[column]
      solution[row] = value / a[row][row]
    }
    return solution.toList()
  }
}

internal fun truePeakKernels(reach: Int) = List(3) { phase ->
  val coefficients = DoubleArray(2 * reach) { tap ->
    val x = tap - (reach - 1) - (phase + 1) / 4.0
    val window = 0.42 + 0.5 * cos(PI * x / reach) + 0.08 * cos(2 * PI * x / reach)
    sin(PI * x) / (PI * x) * window
  }
  val sum = coefficients.sum()
  coefficients.map { it / sum }.toDoubleArray()
}

/** Four-phase windowed sinc peak detection, with headroom for interpolation and PCM rounding. */
internal class PeakLimiter(rate: Int, private val channels: Int) {
  private val reach = 8
  private val attack = (rate * 0.0015).roundToInt().coerceAtLeast(1)
  private val delay = maxOf(attack + reach, reach * 2)
  private val holdFrames = (rate * 0.010).roundToInt()
  private val release = exp(-1.0 / (rate * 0.100))
  private val ceiling = linear(-1.1)
  private val knee = linear(-2.1)
  private val kernels = truePeakKernels(reach)
  /** Upper bound on interpolated magnitude relative to the largest sample in the 16-tap window. */
  private val overshoot = maxOf(1.0, kernels.maxOf { kernel -> kernel.sumOf { abs(it) } })
  private val ring = Array(delay + 1) { DoubleArray(channels) }
  private var index = 0
  private var seen = 0L
  private var level = 1.0
  private var target = 1.0
  private var attackLeft = 0
  private var hold = 0

  val frame = DoubleArray(channels)
  val pendingFrames: Int get() = seen.coerceAtMost(delay.toLong()).toInt()
  val isAtRest: Boolean get() = level == 1.0 && hold == 0 && attackLeft == 0

  /**
   * Processes a chunk of interleaved samples. When the limiter is at rest and neither the chunk
   * nor the preceding interpolator history can exceed the knee after 4× sinc overshoot, skips
   * the sinc convolution while preserving the lookahead ring.
   */
  fun processChunk(samples: DoubleArray, frames: Int, chunkMax: Double, output: ByteBuffer) {
    if (frames <= 0) return
    if (isAtRest && maxOf(chunkMax, historyPeak()) * overshoot <= knee) {
      var offset = 0
      for (f in 0 until frames) {
        val dst = ring[index]
        for (c in 0 until channels) dst[c] = samples[offset++]
        if (++index == ring.size) index = 0
        if (seen++ >= delay) {
          val outFrame = ring[index]
          for (c in 0 until channels) {
            output.putShort((outFrame[c] * 32768.0).roundToInt().coerceIn(-32768, 32767).toShort())
          }
        }
      }
      return
    }
    var offset = 0
    for (f in 0 until frames) {
      for (c in 0 until channels) frame[c] = samples[offset++]
      push(output)
    }
  }

  private fun historyPeak(): Double {
    val historyFrames = seen.coerceAtMost((reach * 2 - 1).toLong()).toInt()
    if (historyFrames == 0) return 0.0
    var peak = 0.0
    var slot = (index - historyFrames + ring.size) % ring.size
    repeat(historyFrames) {
      val row = ring[slot]
      for (c in 0 until channels) {
        val mag = abs(row[c])
        if (mag > peak) peak = mag
      }
      if (++slot == ring.size) slot = 0
    }
    return peak
  }

  /** Emits any buffered lookahead frames in order when returning to unity pass-through. */
  fun drainAtUnityTo(output: ByteBuffer) {
    val count = pendingFrames
    if (count == 0) return
    var slot = (index - count + ring.size) % ring.size
    repeat(count) {
      val row = ring[slot]
      for (c in 0 until channels) {
        output.putShort((row[c] * 32768.0).roundToInt().coerceIn(-32768, 32767).toShort())
      }
      if (++slot == ring.size) slot = 0
    }
    for (row in ring) row.fill(0.0)
    index = 0
    seen = 0L
  }

  fun push(output: ByteBuffer) {
    frame.copyInto(ring[index])
    val first = (index + ring.size - (reach * 2 - 1)) % ring.size
    var peak = 0.0
    for (channel in 0 until channels) {
      peak = maxOf(peak, abs(ring[(first + reach) % ring.size][channel]))
      for (kernel in kernels) {
        var value = 0.0
        var slot = first
        for (coefficient in kernel) {
          value += ring[slot][channel] * coefficient
          if (++slot == ring.size) slot = 0
        }
        peak = maxOf(peak, abs(value))
      }
    }
    if (peak > knee) {
      val width = ceiling - knee
      val over = (peak - knee).coerceAtMost(2 * width)
      val limited = if (peak >= ceiling + width) ceiling else peak - over * over / (4 * width)
      val needed = limited / peak
      if (needed < target) {
        target = needed
        if (attackLeft == 0) attackLeft = attack
      }
      hold = holdFrames
    }
    if (attackLeft > 0) {
      level += (target - level) / attackLeft--
    } else if (hold > 0) {
      hold--
    } else if (level < 1.0) {
      level = 1 - (1 - level) * release
      if (level > 1.0 - 1e-6) level = 1.0
      target = level
    }
    index = (index + 1) % ring.size
    if (seen++ >= delay) {
      for (sample in ring[index]) {
        output.putShort((sample * level * 32768).roundToInt().coerceIn(-32768, 32767).toShort())
      }
    }
  }

  /** Writes the frames still in the lookahead; after it none are pending. */
  fun flushTo(output: ByteBuffer) {
    if (seen == 0L) return
    frame.fill(0.0)
    repeat(delay) { push(output) }
    seen = 0
  }
}
