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
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Full-resolution, clock-synced audio telemetry snapshot for the GPU visualizer and remote
 * telemetry streamer: 64 log-spaced dB bins (20 Hz..16 kHz, tilt-compensated), 128-sample
 * zero-crossing-stabilized L/R waveforms, visual L/R RMS (0..1), and M/S stereo width (0..1).
 */
internal data class RichSpectrumSnapshot(
  val bandsDb: FloatArray,
  val waveL: FloatArray,
  val waveR: FloatArray,
  val rmsL: Float,
  val rmsR: Float,
  val stereoWidth: Float,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is RichSpectrumSnapshot) return false
    return bandsDb.contentEquals(other.bandsDb) &&
      waveL.contentEquals(other.waveL) &&
      waveR.contentEquals(other.waveR) &&
      rmsL == other.rmsL &&
      rmsR == other.rmsR &&
      stereoWidth == other.stereoWidth
  }

  override fun hashCode(): Int {
    var result = bandsDb.contentHashCode()
    result = 31 * result + waveL.contentHashCode()
    result = 31 * result + waveR.contentHashCode()
    result = 31 * result + rmsL.hashCode()
    result = 31 * result + rmsR.hashCode()
    result = 31 * result + stereoWidth.hashCode()
    return result
  }
}

/**
 * What the playing bars hear: the loudness of six bands of what a deck's sink is handed, kept
 * on the sink's own timeline (the presentation time of each buffer) so the bars move with the
 * frame being heard, however far ahead ExoPlayer buffers. The sink hands it every buffer
 * (`analyze`) and where its playout position is whenever the renderer asks (`setClock`); the
 * bars read it from the main thread (`levels`).
 *
 * When a GPU visualizer or remote telemetry streamer registers via `Spectrum.addRichObserver()`,
 * the same FFT power spectrum also produces 64 log-spaced bins (20 Hz..16 kHz with +2.2 dB/octave
 * tilt above 200 Hz) and 128-sample zero-crossing-stabilized stereo L/R waveforms + RMS + stereo
 * width in a lazily-allocated clock-synced ring buffer.
 *
 * As the Apple engine's `SpectrumMeter` and the web app's analyser (`apps/web/src/player/visualizer.ts`):
 * each step of `HOP` frames is a 2048-frame Hann window of the mono mix, summed as power
 * (|X|²/N²) into `PlayingBarsMotion`'s bands.
 */
internal class SpectrumMeter {
  companion object {
    const val WINDOW = 2048
    const val HOP = 1024
    const val RICH_BINS = 64
    const val RICH_WAVEFORM_SAMPLES = 128
    private const val RICH_MIN_FREQ_HZ = 20.0
    private const val RICH_MAX_FREQ_HZ = 16_000.0
    private const val RICH_FLOOR_DB = -88.0
    private val RICH_FLOOR_POWER = 10.0.pow(RICH_FLOOR_DB / 10.0)
    private val RICH_LOG_RATIO = ln(RICH_MAX_FREQ_HZ / RICH_MIN_FREQ_HZ)
    val RICH_EDGES_HZ = DoubleArray(RICH_BINS + 1) { i ->
      RICH_MIN_FREQ_HZ * exp((i.toDouble() / RICH_BINS) * RICH_LOG_RATIO)
    }
    private val RICH_TILT_DB = DoubleArray(RICH_BINS) { i ->
      val centerHz = sqrt(RICH_EDGES_HZ[i] * RICH_EDGES_HZ[i + 1])
      if (centerHz > 200.0) log2(centerHz / 200.0) * 2.2 else 0.0
    }
    /** About 20 seconds of steps at 48 kHz: far more than ExoPlayer buffers ahead. */
    private const val CAPACITY = 1024
    private val hann = DoubleArray(WINDOW) { 0.5 - 0.5 * cos(2 * PI * it / WINDOW) }
  }

  // The playback thread's alone.
  private val pending = DoubleArray(WINDOW)
  private var filled = 0
  private var nextTimeUs: Long? = null
  private val fft = Fft(WINDOW)
  private val real = DoubleArray(WINDOW)
  private val imaginary = DoubleArray(WINDOW)

  // Lazily allocated on the playback thread only when a rich observer is active.
  private var pendingL: FloatArray? = null
  private var pendingR: FloatArray? = null
  private var richPendingReady = false
  private var richBandsScratch: FloatArray? = null
  private var richWaveLScratch: FloatArray? = null
  private var richWaveRScratch: FloatArray? = null

  // Under the lock: steps by the time (µs) each ends at, oldest first, and the clock.
  private val lock = Any()
  private val times = LongArray(CAPACITY)
  private val bands = Array(CAPACITY) { FloatArray(PlayingBarsMotion.BARS) }
  private var start = 0
  private var count = 0

  // Lazily allocated under the lock only when rich snapshots are stored.
  private var richTimes: LongArray? = null
  private var richBands: FloatArray? = null
  private var richWaveL: FloatArray? = null
  private var richWaveR: FloatArray? = null
  private var richRmsL: FloatArray? = null
  private var richRmsR: FloatArray? = null
  private var richStereoWidth: FloatArray? = null
  private var richStart = 0
  private var richCount = 0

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
  fun analyze(samples: DoubleArray, frames: Int, timeUs: Long, sampleRate: Int) {
    analyzeInternal(samples, null, null, frames, timeUs, sampleRate, captureRich = false)
  }

  /**
   * Mono + L/R stereo samples from the sink: computes both the 6-band bars levels and the
   * 64-band tilt-compensated spectrum + stabilized L/R waveform snapshot from a single FFT.
   */
  fun analyzeRich(
    samples: DoubleArray,
    left: FloatArray,
    right: FloatArray,
    frames: Int,
    timeUs: Long,
    sampleRate: Int,
  ) {
    analyzeInternal(samples, left, right, frames, timeUs, sampleRate, captureRich = true)
  }

  private fun analyzeInternal(
    samples: DoubleArray,
    left: FloatArray?,
    right: FloatArray?,
    frames: Int,
    timeUs: Long,
    sampleRate: Int,
    captureRich: Boolean,
  ) {
    if (frames <= 0 || sampleRate <= 0) return
    val expected = nextTimeUs
    // Decoders round their timestamps; a flush resets the meter, so this catches only gaps.
    if (expected == null || kotlin.math.abs(timeUs - expected) > 5_000) {
      filled = 0
      richPendingReady = false
      synchronized(lock) {
        while (count > 0 && times[(start + count - 1) % CAPACITY] > timeUs) count--
        val rTimes = richTimes
        if (rTimes != null) {
          while (richCount > 0 && rTimes[(richStart + richCount - 1) % CAPACITY] > timeUs) richCount--
        }
      }
    }
    nextTimeUs = timeUs + frames * 1_000_000L / sampleRate

    if (!captureRich || left == null || right == null) {
      richPendingReady = false
      for (index in 0 until frames) {
        pending[filled++] = samples[index]
        if (filled == WINDOW) {
          val end = timeUs + (index + 1) * 1_000_000L / sampleRate
          runFft()
          store(measureBasic(sampleRate), end, sampleRate)
          System.arraycopy(pending, HOP, pending, 0, WINDOW - HOP)
          filled = WINDOW - HOP
        }
      }
      return
    }

    val pL = pendingL ?: FloatArray(WINDOW).also { pendingL = it }
    val pR = pendingR ?: FloatArray(WINDOW).also { pendingR = it }
    val bandsOut = richBandsScratch ?: FloatArray(RICH_BINS).also { richBandsScratch = it }
    val waveLOut = richWaveLScratch ?: FloatArray(RICH_WAVEFORM_SAMPLES).also { richWaveLScratch = it }
    val waveROut = richWaveRScratch ?: FloatArray(RICH_WAVEFORM_SAMPLES).also { richWaveRScratch = it }

    if (!richPendingReady) {
      for (i in 0 until filled) {
        val m = pending[i].toFloat()
        pL[i] = m
        pR[i] = m
      }
      richPendingReady = true
    }

    for (index in 0 until frames) {
      pending[filled] = samples[index]
      pL[filled] = left[index]
      pR[filled] = right[index]
      filled++
      if (filled == WINDOW) {
        val end = timeUs + (index + 1) * 1_000_000L / sampleRate
        runFft()
        store(measureBasic(sampleRate), end, sampleRate)
        measureRichBins(sampleRate, bandsOut)
        extractRichWaveform(pL, pR, waveLOut, waveROut, end, sampleRate, bandsOut)
        System.arraycopy(pending, HOP, pending, 0, WINDOW - HOP)
        System.arraycopy(pL, HOP, pL, 0, WINDOW - HOP)
        System.arraycopy(pR, HOP, pR, 0, WINDOW - HOP)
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
    richPendingReady = false
    synchronized(lock) {
      count = 0
      richCount = 0
      clockSpeed = 0f
    }
  }

  /**
   * Each band's power (not dB) as heard at `nanos`, added into `out`, times the volume squared.
   * False while the clock is stopped or stale, or nothing was measured there.
   */
  fun addPower(nanos: Long, out: DoubleArray): Boolean {
    synchronized(lock) {
      if (clockSpeed <= 0f || count == 0) return false
      val elapsed = nanos - clockNanos
      // The renderer asks every few milliseconds while it plays; an old answer means it stopped.
      if (elapsed > 500_000_000L) return false
      val heard = clockUs + (elapsed / 1000.0 * clockSpeed).toLong()
      // The last step to end by the time heard, if it ended no more than two steps before it.
      var low = 0
      var high = count
      while (low < high) {
        val middle = (low + high) / 2
        if (times[(start + middle) % CAPACITY] <= heard) low = middle + 1 else high = middle
      }
      if (low == 0) return false
      val slot = (start + low - 1) % CAPACITY
      if (heard - times[slot] > staleUs) return false
      val gain = (volume * volume).toDouble()
      for (band in out.indices) out[band] += 10.0.pow(bands[slot][band] / 10.0) * gain
      return true
    }
  }

  /** As `addPower`, in dB, for one meter alone. */
  fun levels(nanos: Long): FloatArray? {
    val power = DoubleArray(PlayingBarsMotion.BARS)
    if (!addPower(nanos, power)) return null
    return FloatArray(power.size) { (10 * log10(power[it] + 1e-12)).toFloat() }
  }

  /**
   * Clock-synced 64-band + stereo waveform snapshot as heard at `nanos`, or null when stopped,
   * stale, or no rich telemetry has been captured for this timeline position.
   */
  fun richSnapshot(nanos: Long): RichSpectrumSnapshot? {
    synchronized(lock) {
      if (clockSpeed <= 0f || richCount == 0) return null
      val rTimes = richTimes ?: return null
      val rBands = richBands ?: return null
      val rWaveL = richWaveL ?: return null
      val rWaveR = richWaveR ?: return null
      val rRmsL = richRmsL ?: return null
      val rRmsR = richRmsR ?: return null
      val rStereo = richStereoWidth ?: return null

      val elapsed = nanos - clockNanos
      if (elapsed > 500_000_000L) return null
      val heard = clockUs + (elapsed / 1000.0 * clockSpeed).toLong()

      var low = 0
      var high = richCount
      while (low < high) {
        val middle = (low + high) / 2
        if (rTimes[(richStart + middle) % CAPACITY] <= heard) low = middle + 1 else high = middle
      }
      if (low == 0) return null
      val slot = (richStart + low - 1) % CAPACITY
      if (heard - rTimes[slot] > staleUs) return null

      val bandsCopy = FloatArray(RICH_BINS)
      val waveLCopy = FloatArray(RICH_WAVEFORM_SAMPLES)
      val waveRCopy = FloatArray(RICH_WAVEFORM_SAMPLES)
      System.arraycopy(rBands, slot * RICH_BINS, bandsCopy, 0, RICH_BINS)
      System.arraycopy(rWaveL, slot * RICH_WAVEFORM_SAMPLES, waveLCopy, 0, RICH_WAVEFORM_SAMPLES)
      System.arraycopy(rWaveR, slot * RICH_WAVEFORM_SAMPLES, waveRCopy, 0, RICH_WAVEFORM_SAMPLES)
      var rmsLOut = rRmsL[slot]
      var rmsROut = rRmsR[slot]
      val stereoOut = rStereo[slot]

      val gain = volume.coerceAtLeast(0f)
      if (gain < 0.9999f || gain > 1.0001f) {
        val dbOffset = if (gain > 1e-4f) (20.0 * log10(gain.toDouble())).toFloat() else -120f
        for (i in 0 until RICH_BINS) {
          bandsCopy[i] = max(RICH_FLOOR_DB.toFloat(), bandsCopy[i] + dbOffset)
        }
        for (i in 0 until RICH_WAVEFORM_SAMPLES) {
          waveLCopy[i] = (waveLCopy[i] * gain).coerceIn(-1f, 1f)
          waveRCopy[i] = (waveRCopy[i] * gain).coerceIn(-1f, 1f)
        }
        rmsLOut = (rmsLOut * gain).coerceIn(0f, 1f)
        rmsROut = (rmsROut * gain).coerceIn(0f, 1f)
      }

      return RichSpectrumSnapshot(
        bandsDb = bandsCopy,
        waveL = waveLCopy,
        waveR = waveRCopy,
        rmsL = rmsLOut,
        rmsR = rmsROut,
        stereoWidth = stereoOut,
      )
    }
  }

  private fun runFft() {
    for (index in 0 until WINDOW) {
      real[index] = pending[index] * hann[index]
      imaginary[index] = 0.0
    }
    fft.transform(real, imaginary)
  }

  private fun measureBasic(sampleRate: Int): FloatArray {
    val binHz = sampleRate.toDouble() / WINDOW
    val half = WINDOW / 2
    val scale = 1.0 / (WINDOW.toDouble() * WINDOW)
    return FloatArray(PlayingBarsMotion.BARS) { band ->
      val from = max(1, (PlayingBarsMotion.EDGES_HZ[band] / binHz).toInt())
      val to = min(half, ceil(PlayingBarsMotion.EDGES_HZ[band + 1] / binHz).toInt())
      var sum = 0.0
      for (bin in from until to) sum += real[bin] * real[bin] + imaginary[bin] * imaginary[bin]
      (10 * log10(sum * scale + 1e-12)).toFloat()
    }
  }

  private fun measureRichBins(sampleRate: Int, out: FloatArray) {
    val binHz = sampleRate.toDouble() / WINDOW
    val half = WINDOW / 2
    val scale = 1.0 / (WINDOW.toDouble() * WINDOW)
    for (i in 0 until RICH_BINS) {
      val fLo = RICH_EDGES_HZ[i]
      val fHi = RICH_EDGES_HZ[i + 1]
      val k0 = max(1, floor(fLo / binHz).toInt())
      val k1 = min(half - 1, max(k0, ceil(fHi / binHz).toInt()))
      var maxP = 0.0
      var sumP = 0.0
      var n = 0
      for (k in k0..k1) {
        val p = (real[k] * real[k] + imaginary[k] * imaginary[k]) * scale
        if (p > maxP) maxP = p
        sumP += max(p, RICH_FLOOR_POWER)
        n++
      }
      val maxDb = if (maxP > RICH_FLOOR_POWER) 10.0 * log10(maxP) else RICH_FLOOR_DB
      val avgDb = if (n > 0) 10.0 * log10(sumP / n + 1e-12) else RICH_FLOOR_DB
      out[i] = (maxDb * 0.55 + avgDb * 0.45 + RICH_TILT_DB[i]).toFloat()
    }
  }

  private fun extractRichWaveform(
    pL: FloatArray,
    pR: FloatArray,
    waveLOut: FloatArray,
    waveROut: FloatArray,
    endUs: Long,
    sampleRate: Int,
    bandsOut: FloatArray,
  ) {
    // Rising zero-crossing trigger in the freshest half of the window so oscilloscopes hold steady.
    val searchStart = WINDOW - 1024
    val searchEnd = WINDOW - 512
    var trigger = searchEnd
    for (i in (searchStart + 1)..searchEnd) {
      if (pL[i - 1] <= 0f && pL[i] > 0f) {
        trigger = i
        break
      }
    }
    var sumL2 = 0.0
    var sumR2 = 0.0
    var sumMid2 = 0.0
    var sumSide2 = 0.0
    for (i in 0 until RICH_WAVEFORM_SAMPLES) {
      val idx = trigger + i * 4
      val l = pL[idx].coerceIn(-1f, 1f)
      val r = pR[idx].coerceIn(-1f, 1f)
      waveLOut[i] = l
      waveROut[i] = r
      val ld = l.toDouble()
      val rd = r.toDouble()
      sumL2 += ld * ld
      sumR2 += rd * rd
      val mid = (ld + rd) * 0.5
      val side = (ld - rd) * 0.5
      sumMid2 += mid * mid
      sumSide2 += side * side
    }
    val rmsL = (sqrt(sumL2 / RICH_WAVEFORM_SAMPLES) * 2.15).toFloat().coerceIn(0f, 1f)
    val rmsR = (sqrt(sumR2 / RICH_WAVEFORM_SAMPLES) * 2.15).toFloat().coerceIn(0f, 1f)
    val m = sqrt(sumMid2 / RICH_WAVEFORM_SAMPLES)
    val s = sqrt(sumSide2 / RICH_WAVEFORM_SAMPLES)
    val stereoWidth = if (m + s > 1e-5) ((s / (m + s)) * 2.0).toFloat().coerceIn(0f, 1f) else 0f

    storeRich(bandsOut, waveLOut, waveROut, rmsL, rmsR, stereoWidth, endUs, sampleRate)
  }

  private fun store(levels: FloatArray, endUs: Long, sampleRate: Int) {
    synchronized(lock) {
      staleUs = HOP * 2 * 1_000_000L / sampleRate
      if (count == CAPACITY) {
        start = (start + 1) % CAPACITY
        count--
      }
      val slot = (start + count) % CAPACITY
      times[slot] = endUs
      levels.copyInto(bands[slot])
      count++
    }
  }

  private fun storeRich(
    bandsDb: FloatArray,
    waveL: FloatArray,
    waveR: FloatArray,
    rmsL: Float,
    rmsR: Float,
    stereoWidth: Float,
    endUs: Long,
    sampleRate: Int,
  ) {
    synchronized(lock) {
      staleUs = HOP * 2 * 1_000_000L / sampleRate
      val rTimes = richTimes ?: LongArray(CAPACITY).also { richTimes = it }
      val rBands = richBands ?: FloatArray(CAPACITY * RICH_BINS).also { richBands = it }
      val rWaveL = richWaveL ?: FloatArray(CAPACITY * RICH_WAVEFORM_SAMPLES).also { richWaveL = it }
      val rWaveR = richWaveR ?: FloatArray(CAPACITY * RICH_WAVEFORM_SAMPLES).also { richWaveR = it }
      val rRmsL = richRmsL ?: FloatArray(CAPACITY).also { richRmsL = it }
      val rRmsR = richRmsR ?: FloatArray(CAPACITY).also { richRmsR = it }
      val rStereo = richStereoWidth ?: FloatArray(CAPACITY).also { richStereoWidth = it }

      if (richCount == CAPACITY) {
        richStart = (richStart + 1) % CAPACITY
        richCount--
      }
      val slot = (richStart + richCount) % CAPACITY
      rTimes[slot] = endUs
      System.arraycopy(bandsDb, 0, rBands, slot * RICH_BINS, RICH_BINS)
      System.arraycopy(waveL, 0, rWaveL, slot * RICH_WAVEFORM_SAMPLES, RICH_WAVEFORM_SAMPLES)
      System.arraycopy(waveR, 0, rWaveR, slot * RICH_WAVEFORM_SAMPLES, RICH_WAVEFORM_SAMPLES)
      rRmsL[slot] = rmsL
      rRmsR[slot] = rmsR
      rStereo[slot] = stereoWidth
      richCount++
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
  val activeRichObservers = AtomicInteger(0)

  fun addObserver() {
    activeObservers.incrementAndGet()
  }

  fun removeObserver() {
    activeObservers.updateAndGet { current -> if (current > 0) current - 1 else 0 }
  }

  fun addRichObserver() {
    activeRichObservers.incrementAndGet()
  }

  fun removeRichObserver() {
    activeRichObservers.updateAndGet { current -> if (current > 0) current - 1 else 0 }
  }

  /** Each band's level in dB, as heard at `nanos` (`System.nanoTime`); null when nothing plays here. */
  fun levels(nanos: Long): FloatArray? {
    val power = DoubleArray(PlayingBarsMotion.BARS)
    var heard = false
    for (meter in meters) heard = meter.addPower(nanos, power) || heard
    if (!heard) return null
    return FloatArray(power.size) { (10 * log10(power[it] + 1e-12)).toFloat() }
  }

  /**
   * Rich 64-band + stereo waveform snapshot from the active (highest-volume) live meter at
   * `nanos`, or null when no live meter has rich telemetry within `staleUs`.
   */
  fun richSnapshot(nanos: Long): RichSpectrumSnapshot? {
    var bestVolume = Float.NEGATIVE_INFINITY
    var bestSnapshot: RichSpectrumSnapshot? = null
    for (meter in meters) {
      val vol = meter.volume
      if (bestSnapshot != null && vol <= bestVolume) continue
      val snap = meter.richSnapshot(nanos) ?: continue
      bestVolume = vol
      bestSnapshot = snap
    }
    return bestSnapshot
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
  // Kept empty until a rich observer is active so PlayingBarsView pays zero stereo overhead.
  private var left = FloatArray(0)
  private var right = FloatArray(0)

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
      val rich = Spectrum.activeRichObservers.get() > 0
      if (rich || Spectrum.activeObservers.get() > 0) {
        measure(buffer, presentationTimeUs, rich)
      }
    }
    return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
  }

  private fun measure(buffer: ByteBuffer, timeUs: Long, rich: Boolean) {
    val bytes = when (encoding) {
      C.ENCODING_PCM_16BIT -> 2
      C.ENCODING_PCM_FLOAT -> 4
      else -> return
    }
    if (channels <= 0 || sampleRate <= 0) return
    val frames = buffer.remaining() / (bytes * channels)
    if (frames <= 0) return
    if (mono.size < frames) mono = DoubleArray(frames)
    val view = buffer.duplicate().order(ByteOrder.nativeOrder())
    var position = view.position()

    if (!rich) {
      for (frame in 0 until frames) {
        var sum = 0.0
        for (channel in 0 until channels) {
          sum += if (bytes == 2) view.getShort(position) / 32768.0 else view.getFloat(position).toDouble()
          position += bytes
        }
        mono[frame] = sum / channels
      }
      meter.analyze(mono, frames, timeUs, sampleRate)
      return
    }

    if (left.size < frames) left = FloatArray(frames)
    if (right.size < frames) right = FloatArray(frames)

    when (channels) {
      1 -> {
        for (frame in 0 until frames) {
          val s = if (bytes == 2) view.getShort(position) / 32768.0 else view.getFloat(position).toDouble()
          position += bytes
          mono[frame] = s
          val sf = s.toFloat()
          left[frame] = sf
          right[frame] = sf
        }
      }
      2 -> {
        for (frame in 0 until frames) {
          val l = if (bytes == 2) view.getShort(position) / 32768.0 else view.getFloat(position).toDouble()
          val r = if (bytes == 2) view.getShort(position + bytes) / 32768.0 else view.getFloat(position + bytes).toDouble()
          position += bytes * 2
          mono[frame] = (l + r) * 0.5
          left[frame] = l.toFloat()
          right[frame] = r.toFloat()
        }
      }
      else -> {
        // Standard ITU layout: ch0 = FL, ch1 = FR, ch2 = FC, ch3 = LFE, ch4+ = even L / odd R surrounds.
        val centerWeight = 0.70710678
        var wL = 1.0 + centerWeight
        var wR = 1.0 + centerWeight
        for (c in 4 until channels) {
          if (c % 2 == 0) wL += centerWeight else wR += centerWeight
        }
        val invWL = 1.0 / wL
        val invWR = 1.0 / wR
        for (frame in 0 until frames) {
          var sum = 0.0
          var lAcc = 0.0
          var rAcc = 0.0
          for (channel in 0 until channels) {
            val s = if (bytes == 2) view.getShort(position) / 32768.0 else view.getFloat(position).toDouble()
            position += bytes
            sum += s
            when {
              channel == 0 -> lAcc += s
              channel == 1 -> rAcc += s
              channel == 2 -> {
                lAcc += s * centerWeight
                rAcc += s * centerWeight
              }
              channel >= 4 -> {
                if (channel % 2 == 0) lAcc += s * centerWeight else rAcc += s * centerWeight
              }
            }
          }
          mono[frame] = sum / channels
          left[frame] = (lAcc * invWL).toFloat().coerceIn(-1f, 1f)
          right[frame] = (rAcc * invWR).toFloat().coerceIn(-1f, 1f)
        }
      }
    }
    meter.analyzeRich(mono, left, right, frames, timeUs, sampleRate)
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
