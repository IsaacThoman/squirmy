package com.squirmy.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessingPipeline
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.AudioProcessor.StreamMetadata
import androidx.media3.common.audio.BaseAudioProcessor
import com.google.common.collect.ImmutableList
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackDspTest {
  /**
   * Media3's pipeline tells a processor its stream has ended again on every pass while the one
   * before it has ended (as the sink drains when a song's audio setup changes, AAC to FLAC). The
   * lookahead's tail goes out once: re-sent, the drain never ended and the sink played it on a
   * loop, the song's clock running on past its end.
   */
  @Test fun drainBehindAnotherProcessorEndsWithEveryFrameOnce() {
    val passThrough = object : BaseAudioProcessor() {
      override fun onConfigure(inputAudioFormat: AudioFormat) = inputAudioFormat
      override fun queueInput(inputBuffer: ByteBuffer) {
        val output = replaceOutputBuffer(inputBuffer.remaining())
        output.put(inputBuffer).flip()
      }
    }
    val pipeline = AudioProcessingPipeline(ImmutableList.of<AudioProcessor>(passThrough, PlaybackDsp()))
    pipeline.configure(AudioFormat(44100, 2, C.ENCODING_PCM_16BIT))
    pipeline.flush(StreamMetadata.DEFAULT)
    val frames = 4096
    val input = ByteBuffer.allocateDirect(frames * 4).order(ByteOrder.nativeOrder())
    repeat(frames * 2) { input.putShort((it % 200 - 100).toShort()) }
    input.flip()
    var out = 0
    while (input.hasRemaining()) {
      pipeline.queueInput(input)
      out += pipeline.output.remaining().also { pipeline.output.position(pipeline.output.limit()) }
    }
    pipeline.queueEndOfStream()
    var passes = 0
    while (!pipeline.isEnded && passes++ < 100) {
      val output = pipeline.output
      out += output.remaining()
      output.position(output.limit())
    }
    assertTrue("the drain never ended", pipeline.isEnded)
    assertEquals(frames * 4, out)
  }

  @Test fun quietSignalKeepsEverySampleAcrossTheLookaheadAndDrain() {
    val samples = ShortArray(217) { (it * 17 - 800).toShort() }
    val output = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.nativeOrder())
    val limiter = PeakLimiter(48000, 1)
    for (sample in samples) {
      limiter.frame[0] = sample / 32768.0
      limiter.push(output)
    }
    limiter.flushTo(output)
    assertEquals(samples.size * 2, output.position())
    output.flip()
    for (sample in samples) assertEquals(sample, output.short)
  }

  @Test fun limitsAnIntersamplePeakAndLinksBothChannels() {
    val frames = 8192
    val output = ByteBuffer.allocate(frames * 4).order(ByteOrder.nativeOrder())
    val limiter = PeakLimiter(48000, 2)
    // An Fs/4 sine at this phase has intersample peaks sqrt(2) times its sample peaks.
    for (index in 0 until frames) {
      val sample = 1.10 * sin(PI / 4 + index * PI / 2)
      limiter.frame[0] = sample
      limiter.frame[1] = sample / 2
      limiter.push(output)
    }
    limiter.flushTo(output)
    assertEquals(frames * 4, output.position())
    var peak = 0.0
    for (index in 1024 until frames - 1024) {
      val left = output.getShort(index * 4) / 32768.0
      val right = output.getShort(index * 4 + 2) / 32768.0
      assertEquals(left / 2, right, 1.0 / 32768)
      peak = maxOf(peak, abs(left) * sqrt(2.0))
    }
    assertTrue("peak was $peak", peak <= 10.0.pow(-1.0 / 20))
    assertTrue("peak was $peak", peak > 10.0.pow(-1.5 / 20))
  }

  @Test fun adjacentBoostsReachTheirIndividualCenterGains() {
    val rate = 48000
    val curve = EqualizerCurve(List(10) { if (it == 4 || it == 5) 6.0 else 0.0 }, -3.0)
    val eq = Equalizer(curve, rate, 2)
    val target = 10.0.pow(3.0 / 20)
    var before = 0.0
    var after = 0.0
    repeat(rate) { frame ->
      val input = 0.1 * sin(2 * PI * 500 * frame / rate)
      val output = eq.process(input, 0)
      assertEquals(0.0, eq.process(0.0, 1), 0.0000001)
      if (frame >= rate / 2) {
        before += input * input
        after += output * output
      }
    }
    assertEquals(target, sqrt(after / before), 0.002)
  }

  private fun measuredDb(curve: EqualizerCurve, frequencyHz: Double, rate: Int = 48000): Double {
    val eq = Equalizer(curve, rate, 2)
    var before = 0.0
    var after = 0.0
    repeat(rate) { frame ->
      val input = 0.1 * sin(2 * PI * frequencyHz * frame / rate)
      val output = eq.process(input, 0)
      if (frame >= rate / 2) {
        before += input * input
        after += output * output
      }
    }
    return 20.0 * log10(sqrt(after / before))
  }

  @Test fun parametricPeakingLowShelfAndHighShelfMatchExpectedResponse() {
    val peak = EqualizerCurve(
      preampDb = 0.0,
      filters = listOf(ParametricFilter(type = "peaking", frequencyHz = 1000.0, gainDb = 6.0, q = 2.0)),
    )
    assertEquals(6.0, measuredDb(peak, 1000.0), 0.05)
    assertEquals(0.0, measuredDb(peak, 80.0), 0.1)

    val lowShelf = EqualizerCurve(
      preampDb = 0.0,
      filters = listOf(ParametricFilter(type = "lowshelf", frequencyHz = 200.0, gainDb = 6.0, q = 0.7071)),
    )
    assertEquals(6.0, measuredDb(lowShelf, 30.0), 0.15)
    assertEquals(3.0, measuredDb(lowShelf, 200.0), 0.1)
    assertEquals(0.0, measuredDb(lowShelf, 4000.0), 0.1)

    val highShelf = EqualizerCurve(
      preampDb = 0.0,
      filters = listOf(ParametricFilter(type = "highshelf", frequencyHz = 4000.0, gainDb = -6.0, q = 0.7071)),
    )
    assertEquals(0.0, measuredDb(highShelf, 200.0), 0.1)
    assertEquals(-3.0, measuredDb(highShelf, 4000.0), 0.15)
    assertEquals(-6.0, measuredDb(highShelf, 15000.0), 0.25)

    // Preamp below -12 dB (up to -24 dB) is honored for steep parametric boosts.
    val preampOnly = EqualizerCurve(
      preampDb = -18.0,
      filters = listOf(ParametricFilter(type = "peaking", frequencyHz = 1000.0, gainDb = 0.0, q = 1.0)),
    )
    assertEquals(-18.0, measuredDb(preampOnly, 1000.0), 0.05)
  }

  @Test fun graphicToParametricSwitchCrossfadesWithoutStepping() {
    val rate = 48000
    val dsp = PlaybackDsp()
    dsp.curve = EqualizerCurve(List(10) { if (it == 5) 10.0 else 0.0 }, 0.0)
    dsp.configure(AudioFormat(rate, 2, C.ENCODING_PCM_16BIT))
    dsp.flush(StreamMetadata.DEFAULT)

    val totalFrames = rate
    val changeFrame = rate / 2
    val chunkFrames = 1024
    val outLeft = DoubleArray(totalFrames)
    var written = 0
    var frame = 0
    while (frame < totalFrames) {
      if (frame >= changeFrame) {
        dsp.curve = EqualizerCurve(
          preampDb = 0.0,
          filters = listOf(
            ParametricFilter(type = "lowshelf", frequencyHz = 100.0, gainDb = 4.0, q = 0.71),
            ParametricFilter(type = "peaking", frequencyHz = 1000.0, gainDb = -8.0, q = 1.5),
          ),
        )
      }
      val count = minOf(chunkFrames, totalFrames - frame)
      val input = ByteBuffer.allocateDirect(count * 4).order(ByteOrder.nativeOrder())
      repeat(count) { i ->
        val sample = (0.15 * sin(2 * PI * 1000.0 * (frame + i) / rate) * 32768.0).toInt().toShort()
        input.putShort(sample)
        input.putShort(sample)
      }
      input.flip()
      dsp.queueInput(input)
      val output = dsp.output
      while (output.remaining() >= 4 && written < totalFrames) {
        outLeft[written++] = output.short / 32768.0
        output.short
      }
      frame += count
    }
    dsp.queueEndOfStream()
    val tail = dsp.output
    while (tail.remaining() >= 4 && written < totalFrames) {
      outLeft[written++] = tail.short / 32768.0
      tail.short
    }
    assertEquals(totalFrames, written)

    val louder = 0.15 * 10.0.pow(10.0 / 20.0)
    val maxSlope = louder * (2.0 * PI * 1000.0 / rate)
    val levelStep = louder / (rate * 0.01)
    var maxDelta = 0.0
    for (i in 2000 until totalFrames - 2000) {
      maxDelta = maxOf(maxDelta, abs(outLeft[i] - outLeft[i - 1]))
    }
    assertTrue("max step $maxDelta exceeded smooth crossfade bound", maxDelta < (maxSlope + levelStep) * 1.2)
  }
}
