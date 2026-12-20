package com.squirmy.audio

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

/**
 * What the playing bars hear: the loudness of six bands of what a deck's sink is handed, kept
 * on the sink's own timeline (the presentation time of each buffer) so the bars move with the
 * frame being heard, however far ahead ExoPlayer buffers. The sink hands it every buffer
 * (`analyze`) and where its playout position is whenever the renderer asks (`setClock`); the
 * bars read it from the main thread (`levels`).
 *
 * As the Apple engine's `SpectrumMeter` and the web app's analyser (`apps/web/src/player/visualizer.ts`):
 * each step of `HOP` frames is a 2048-frame Hann window of the mono mix, summed as power
 * (|X|²/N²) into `PlayingBarsMotion`'s bands.
 */
internal class SpectrumMeter {
  companion object {
    const val WINDOW = 2048
    const val HOP = 1024
    /** About 20 seconds of steps at 48 kHz: far more than ExoPlayer buffers ahead. */
    private const val CAPACITY = 1024
    private val hann = DoubleArray(WINDOW) { 0.5 - 0.5 * cos(2 * PI * it / WINDOW) }
  }

  // The playback thread's alone.
  private val pending = DoubleArray(WINDOW)
  private var visualizer: VisualizerAnalyzer? = null
  private var studio: StudioMeter? = null
  private var filled = 0
  private var nextTimeUs: Long? = null
  private val fft = Fft(WINDOW)
  private val real = DoubleArray(WINDOW)
  private val imaginary = DoubleArray(WINDOW)

  // Under the lock: steps by the time (µs) each ends at, oldest first, and the clock.
  private val lock = Any()
  private val times = LongArray(CAPACITY)
  private val bands = Array(CAPACITY) { FloatArray(PlayingBarsMotion.BARS) }
  private val details = arrayOfNulls<VisualizerFrame>(CAPACITY)
  private var start = 0
  private var count = 0
  private var clockUs = 0L
  private var clockNanos = 0L
  private var clockSpeed = 0f
  /** Two steps, in µs: older than that, a step is not what is heard. */
  private var staleUs = HOP * 2 * 1_000_000L / 48_000

  /** The deck's volume (a crossfade's, the sleep timer's): its power counts this much squared. */
  @Volatile var volume = 1f

  /**
   * Mono samples (as -1…1) from `samples`, the first heard at `timeUs` on the sink's timeline.
   * A time other than the one after the last means a flush or a gap: what was measured from
   * there on is dropped and the window starts over.
   */
  fun analyze(samples: DoubleArray, frames: Int, timeUs: Long, sampleRate: Int, stereo: FloatArray? = null) {
    if (frames <= 0 || sampleRate <= 0) return
    val expected = nextTimeUs
    // Decoders round their timestamps; a flush resets the meter, so this catches only gaps.
    if (expected == null || kotlin.math.abs(timeUs - expected) > 5_000) {
      filled = 0
      visualizer = null
      studio = null
      synchronized(lock) {
        while (count > 0 && times[(start + count - 1) % CAPACITY] > timeUs) count--
      }
    }
    if (stereo == null || Spectrum.studioObservers.get() == 0) studio = null
    else if (studio?.rate != sampleRate) studio = StudioMeter(sampleRate)
    if (stereo == null) visualizer = null
    else if (visualizer == null) visualizer = VisualizerAnalyzer()
    nextTimeUs = timeUs + frames * 1_000_000L / sampleRate
    for (index in 0 until frames) {
      if (stereo != null) {
        visualizer?.append(stereo, index, filled)
        studio?.append(stereo[index * 2], stereo[index * 2 + 1])
      }
      pending[filled++] = samples[index]
      if (filled == WINDOW) {
        val end = timeUs + (index + 1) * 1_000_000L / sampleRate
        val levels = measure(sampleRate)
        val detail = visualizer?.measure(real, imaginary, sampleRate)
        if (detail != null) studio?.read(detail)
        store(levels, end, sampleRate, detail)
        System.arraycopy(pending, HOP, pending, 0, WINDOW - HOP)
        filled = WINDOW - HOP
      }
    }
  }

  /** The sink plays `positionUs` at `nanos` (`System.nanoTime`), moving at `speed`; 0 while it does not play. */
  fun setClock(positionUs: Long, nanos: Long, speed: Float) {
    synchronized(lock) {
      clockUs = positionUs
      clockNanos = nanos
      clockSpeed = speed
    }
  }

  /** Forgets everything, when the sink starts over. */
  fun reset() {
    filled = 0
    nextTimeUs = null
    visualizer = null
    studio = null
    synchronized(lock) {
      details.fill(null)
      count = 0
      clockSpeed = 0f
    }
  }

  /**
   * Each band's power (not dB) as heard at `nanos`, added into `out`, times the volume squared.
   * False while the clock is stopped or stale, or nothing was measured there.
   */
  fun addPower(nanos: Long, out: DoubleArray): Boolean {
    synchronized(lock) {
      val slot = heardSlot(nanos)
      if (slot < 0) return false
      val gain = (volume * volume).toDouble()
      for (band in out.indices) out[band] += 10.0.pow(bands[slot][band] / 10.0) * gain
      return true
    }
  }

  /** Both observers read the same slot under the meter lock. */
  private fun heardSlot(nanos: Long): Int {
    if (clockSpeed <= 0f || count == 0) return -1
    val elapsed = nanos - clockNanos
    // The renderer asks every few milliseconds while it plays; an old answer means it stopped.
    if (elapsed > 500_000_000L) return -1
    val heard = clockUs + (elapsed / 1000.0 * clockSpeed).toLong()
    // The last step to end by the time heard, if it ended no more than two steps before it.
    var low = 0
    var high = count
    while (low < high) {
      val middle = (low + high) / 2
      if (times[(start + middle) % CAPACITY] <= heard) low = middle + 1 else high = middle
    }
    if (low == 0) return -1
    val slot = (start + low - 1) % CAPACITY
    if (heard - times[slot] > staleUs) return -1
    return slot
  }

  fun visualizerFrame(nanos: Long): VisualizerFrame? = synchronized(lock) {
    val slot = heardSlot(nanos)
    if (slot < 0) null else details[slot]
  }

  fun clearDetails() = synchronized(lock) { details.fill(null) }

  /** As `addPower`, in dB, for one meter alone. */
  fun levels(nanos: Long): FloatArray? {
    val power = DoubleArray(PlayingBarsMotion.BARS)
    if (!addPower(nanos, power)) return null
    return FloatArray(power.size) { (10 * log10(power[it] + 1e-12)).toFloat() }
  }

  private fun measure(sampleRate: Int): FloatArray {
    for (index in 0 until WINDOW) {
      real[index] = pending[index] * hann[index]
      imaginary[index] = 0.0
    }
    fft.transform(real, imaginary)
    val binHz = sampleRate.toDouble() / WINDOW
    val half = WINDOW / 2
    val scale = 1.0 / (WINDOW.toDouble() * WINDOW)
    return FloatArray(PlayingBarsMotion.BARS) { band ->
      val from = max(1, (PlayingBarsMotion.EDGES_HZ[band] / binHz).toInt())
      val to = min(half, kotlin.math.ceil(PlayingBarsMotion.EDGES_HZ[band + 1] / binHz).toInt())
      var sum = 0.0
      for (bin in from until to) sum += real[bin] * real[bin] + imaginary[bin] * imaginary[bin]
      (10 * log10(sum * scale + 1e-12)).toFloat()
    }
  }

  private fun store(levels: FloatArray, endUs: Long, sampleRate: Int, detail: VisualizerFrame?) {
    synchronized(lock) {
      staleUs = HOP * 2 * 1_000_000L / sampleRate
      if (count == CAPACITY) {
        start = (start + 1) % CAPACITY
        count--
      }
      val slot = (start + count) % CAPACITY
      times[slot] = endUs
      levels.copyInto(bands[slot])
      details[slot] = detail
      count++
    }
  }
}

/** An in-place radix-2 FFT of a power-of-two size. */
internal class Fft(private val size: Int) {
  private val cosines = DoubleArray(size / 2) { cos(2 * PI * it / size) }
  private val sines = DoubleArray(size / 2) { -sin(2 * PI * it / size) }

  fun transform(real: DoubleArray, imaginary: DoubleArray) {
    var j = 0
    for (i in 1 until size) {
      var bit = size shr 1
      while (j and bit != 0) {
        j = j xor bit
        bit = bit shr 1
      }
      j = j xor bit
      if (i < j) {
        var swap = real[i]; real[i] = real[j]; real[j] = swap
        swap = imaginary[i]; imaginary[i] = imaginary[j]; imaginary[j] = swap
      }
    }
    var length = 2
    while (length <= size) {
      val stride = size / length
      for (offset in 0 until size step length) {
        for (k in 0 until length / 2) {
          val wr = cosines[k * stride]
          val wi = sines[k * stride]
          val a = offset + k
          val b = a + length / 2
          val vr = real[b] * wr - imaginary[b] * wi
          val vi = real[b] * wi + imaginary[b] * wr
          real[b] = real[a] - vr
          imaginary[b] = imaginary[a] - vi
          real[a] += vr
          imaginary[a] += vi
        }
      }
      length = length shl 1
    }
  }
}

/**
 * Every deck's meter: a crossfade plays two decks at once, and the bars hear the two mixed, each
 * at its volume. Made with the process, so the bars never start the engine to read it.
 */
internal object Spectrum {
  val meters = CopyOnWriteArraySet<SpectrumMeter>()
  val activeObservers = AtomicInteger(0)

  val visualizerObservers = AtomicInteger(0)
  val studioObservers = AtomicInteger(0)

  fun addVisualizer() {
    visualizerObservers.incrementAndGet()
    addObserver()
  }

  fun removeVisualizer() {
    removeObserver()
    if (visualizerObservers.decrementAndGet() == 0) meters.forEach { it.clearDetails() }
  }

  fun visualizerFrame(nanos: Long): VisualizerFrame? {
    var combined: VisualizerFrame? = null
    for (meter in meters) {
      val frame = meter.visualizerFrame(nanos) ?: continue
      if (combined == null) combined = VisualizerFrame()
      combined.mix(frame, meter.volume)
    }
    return combined
  }

  fun addObserver() {
    activeObservers.incrementAndGet()
  }

  fun removeObserver() {
    activeObservers.updateAndGet { current -> if (current > 0) current - 1 else 0 }
  }

  /** Each band's level in dB, as heard at `nanos` (`System.nanoTime`); null when nothing plays here. */
  fun levels(nanos: Long): FloatArray? {
    val power = DoubleArray(PlayingBarsMotion.BARS)
    var heard = false
    for (meter in meters) heard = meter.addPower(nanos, power) || heard
    if (!heard) return null
    return FloatArray(power.size) { (10 * log10(power[it] + 1e-12)).toFloat() }
  }
}

/**
 * A deck's sink, measured for the playing bars: each buffer it is handed is analysed under its
 * presentation time, and each playout position the renderer reads becomes the meter's clock,
 * so the bars follow what is heard after the AudioTrack's buffer, at any playback speed. What it
 * hears is before the sink's own processors (ReplayGain, the equalizer, the limiter); the bars
 * follow their loudest band, so none of those change much how they move.
 */
@UnstableApi
internal class MeteredAudioSink(sink: AudioSink) : ForwardingAudioSink(sink) {
  val meter = SpectrumMeter()
  private var encoding = C.ENCODING_INVALID
  private var channels = 0
  private var sampleRate = 0
  private var playing = false
  private var lastBufferUs = C.TIME_UNSET
  private var mono = DoubleArray(0)
  private var stereo = FloatArray(0)

  init {
    Spectrum.meters.add(meter)
  }

  override fun configure(inputFormat: Format, specifiedBufferSize: Int, outputChannels: IntArray?) {
    encoding = inputFormat.pcmEncoding
    channels = inputFormat.channelCount
    sampleRate = inputFormat.sampleRate
    super.configure(inputFormat, specifiedBufferSize, outputChannels)
  }

  override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
    // A buffer the sink could not take whole comes back with the rest of it, at the same time.
    if (presentationTimeUs != lastBufferUs) {
      lastBufferUs = presentationTimeUs
      if (Spectrum.activeObservers.get() > 0) {
        measure(buffer, presentationTimeUs)
      }
    }
    return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
  }

  private fun measure(buffer: ByteBuffer, timeUs: Long) {
    val bytes = when (encoding) {
      C.ENCODING_PCM_16BIT -> 2
      C.ENCODING_PCM_FLOAT -> 4
      else -> return
    }
    if (channels <= 0 || sampleRate <= 0) return
    val frames = buffer.remaining() / (bytes * channels)
    if (mono.size < frames) mono = DoubleArray(frames)
    val detail = Spectrum.visualizerObservers.get() > 0
    if (detail && stereo.size < frames * 2) stereo = FloatArray(frames * 2)
    val view = buffer.duplicate().order(ByteOrder.nativeOrder())
    var position = view.position()
    for (frame in 0 until frames) {
      var sum = 0.0
      for (channel in 0 until channels) {
        val sample = if (bytes == 2) view.getShort(position) / 32768.0 else view.getFloat(position).toDouble()
        sum += sample
        if (detail && channel < 2) stereo[frame * 2 + channel] = sample.toFloat()
        position += bytes
      }
      mono[frame] = sum / channels
      if (detail && channels == 1) stereo[frame * 2 + 1] = stereo[frame * 2]
    }
    meter.analyze(mono, frames, timeUs, sampleRate, if (detail) stereo else null)
  }

  override fun getCurrentPositionUs(sourceEnded: Boolean): Long {
    val position = super.getCurrentPositionUs(sourceEnded)
    if (position != AudioSink.CURRENT_POSITION_NOT_SET) {
      meter.setClock(position, System.nanoTime(), if (playing) playbackParameters.speed else 0f)
    }
    return position
  }

  override fun setVolume(volume: Float) {
    meter.volume = volume
    super.setVolume(volume)
  }

  override fun play() {
    playing = true
    super.play()
  }

  override fun pause() {
    playing = false
    meter.setClock(0, System.nanoTime(), 0f)
    super.pause()
  }

  override fun flush() {
    playing = false
    lastBufferUs = C.TIME_UNSET
    meter.reset()
    super.flush()
  }

  override fun reset() {
    playing = false
    lastBufferUs = C.TIME_UNSET
    meter.reset()
    super.reset()
  }

  override fun release() {
    Spectrum.meters.remove(meter)
    super.release()
  }
}

/**
 * The playing bars' motion, as the web app's (`apps/web/src/player/visualizer.ts`) and the
 * Apple engine's (`Spectrum.swift`): keep the numbers in step. Each bar's height from 0 (a dot)
 * to 1, one frame at a time.
 */
internal class PlayingBarsMotion {
  companion object {
    const val BARS = 6
    val EDGES_HZ = doubleArrayOf(40.0, 120.0, 240.0, 530.0, 1800.0, 4700.0, 12_000.0)
    val OFFSET_DB = floatArrayOf(-2f, -3f, 4f, 5f, 10f, 7f)
    val RESTING = floatArrayOf(0.35f, 0.1f, 0.6f, 0.45f, 0.25f, 0.15f)
    private const val RANGE_DB = 24f
    private const val CEILING_FALL_DB_PER_SECOND = 3f
    private const val CEILING_FLOOR_DB = -50f
    private const val FOLLOW = 0.03
    private const val SETTLE = 0.12
    private val SWELL_A = doubleArrayOf(5.3, 7.1, 6.2, 8.9, 11.3, 9.7)
    private val SWELL_B = doubleArrayOf(13.1, 9.4, 15.7, 12.2, 17.9, 21.4)
    private val SYNTHETIC_CENTER = doubleArrayOf(0.35, 0.25, 0.45, 0.42, 0.35, 0.25)
    private val SYNTHETIC_KICK = doubleArrayOf(0.45, 0.4, 0.15, 0.0, 0.05, 0.12)

    /** A steady beat in the low bars and slow swells above it, for music this device cannot hear. */
    fun synthetic(seconds: Double, out: FloatArray = FloatArray(BARS)): FloatArray {
      val beat = (seconds * 2) % 1
      val kick = exp(-beat / 0.12)
      for (bar in 0 until BARS) {
        val wave = sin(seconds * SWELL_A[bar] + bar * 1.7) * 0.32 + sin(seconds * SWELL_B[bar] + bar * 2.9) * 0.2
        out[bar] = clamp((SYNTHETIC_CENTER[bar] + wave + kick * SYNTHETIC_KICK[bar]).toFloat())
      }
      return out
    }

    private fun clamp(value: Float) = value.coerceIn(0f, 1f)
  }

  sealed interface Input {
    class Audio(val levelsDb: FloatArray) : Input
    class Synthetic(val seconds: Double) : Input
    object Rest : Input
  }

  val levels = RESTING.copyOf()
  private var ceiling = CEILING_FLOOR_DB
  private val target = FloatArray(BARS)

  /** Moves the bars on by `seconds`. Returns whether they are still moving. */
  fun step(input: Input, seconds: Double): Boolean {
    val dt = seconds.coerceIn(0.0, 0.1)
    when (input) {
      is Input.Audio -> {
        var loudest = Float.NEGATIVE_INFINITY
        for (bar in 0 until BARS) loudest = max(loudest, input.levelsDb[bar] + OFFSET_DB[bar])
        ceiling = maxOf(loudest, ceiling - CEILING_FALL_DB_PER_SECOND * dt.toFloat(), CEILING_FLOOR_DB)
        for (bar in 0 until BARS) target[bar] = clamp((input.levelsDb[bar] + OFFSET_DB[bar] - ceiling + RANGE_DB) / RANGE_DB)
      }
      is Input.Synthetic -> synthetic(input.seconds, target)
      Input.Rest -> RESTING.copyInto(target)
    }
    val rest = input === Input.Rest
    val follow = (1 - exp(-dt / if (rest) SETTLE else FOLLOW)).toFloat()
    var moving = !rest
    for (bar in 0 until BARS) {
      val gap = target[bar] - levels[bar]
      if (kotlin.math.abs(gap) < 0.002f) levels[bar] = target[bar]
      else {
        levels[bar] += gap * follow
        moving = true
      }
    }
    return moving
  }
}
