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
}
