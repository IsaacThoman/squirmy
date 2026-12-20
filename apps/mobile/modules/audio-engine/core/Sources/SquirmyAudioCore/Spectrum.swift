import Accelerate
import Foundation

/// High-resolution visualizer audio snapshot captured on the output's heard timeline.
public struct RichSpectrumSnapshot: Sendable {
  public static let bandCount = 64
  public static let waveformCount = 128

  /// 64 log-spaced spectrum bins across 20 Hz..16 kHz in dBFS, with +2.2 dB/octave tilt above 200 Hz.
  public let bandsDb: [Float]
  /// 128 left-channel waveform samples in [-1, 1], zero-crossing stabilized.
  public let waveL: [Float]
  /// 128 right-channel waveform samples in [-1, 1], zero-crossing stabilized.
  public let waveR: [Float]
  /// Visual RMS level (0..1) for left channel.
  public let rmsL: Float
  /// Visual RMS level (0..1) for right channel.
  public let rmsR: Float
  /// Mid/side stereo width estimate (0..1).
  public let stereoWidth: Float
  /// Timeline frame at which this analysis window ended.
  public let heardFrame: Int64

  public init(
    bandsDb: [Float],
    waveL: [Float],
    waveR: [Float],
    rmsL: Float,
    rmsR: Float,
    stereoWidth: Float,
    heardFrame: Int64
  ) {
    self.bandsDb = bandsDb
    self.waveL = waveL
    self.waveR = waveR
    self.rmsL = rmsL
    self.rmsR = rmsR
    self.stereoWidth = stereoWidth
    self.heardFrame = heardFrame
  }
}

/**
 * What the playing bars and GPU visualizers hear: the loudness of six bands (and, when a rich
 * visualizer observer is attached, 64 log-spaced bands plus stereo waveforms) of what the engine
 * queues, kept on the output's timeline so visuals move with the frame being heard, AirPlay's
 * seconds of lead included. The engine hands it every frame it queues (`analyze`) and where its
 * clock is on each step (`setClock`); consumers read it from render threads (`levels`,
 * `richSnapshot`).
 *
 * Each step of `hop` frames is a 2048-frame Hann window of the mono mix, as the web app's
 * analyser reads (`apps/web/src/player/visualizer.ts`), summed as power into `PlayingBarsMotion`'s
 * bands and, only when `richObserverCount > 0`, into 64 log-spaced bins from the same FFT power
 * array alongside zero-crossing stabilized stereo L/R waveforms.
 */
public final class SpectrumMeter {
  public static let window = 2048
  public static let hop = 1024
  /// About 20 seconds of steps at 48 kHz: more than AirPlay renders ahead. Power of two for ring masking.
  private static let capacity = 1024
  private static let richMinFreqHz = 20.0
  private static let richMaxFreqHz = 16_000.0
  private static let richBandCount = RichSpectrumSnapshot.bandCount
  private static let richWaveCount = RichSpectrumSnapshot.waveformCount
  private static let richEdgesHz: [Double] = {
    let ratio = log(richMaxFreqHz / richMinFreqHz)
    return (0...richBandCount).map { i in
      richMinFreqHz * exp((Double(i) / Double(richBandCount)) * ratio)
    }
  }()
  private static let richTiltDb: [Float] = {
    (0..<richBandCount).map { i in
      let centerHz = sqrt(richEdgesHz[i] * richEdgesHz[i + 1])
      return centerHz > 200.0 ? Float(log2(centerHz / 200.0) * 2.2) : 0
    }
  }()

  private let lock = NSLock()
  private let requireObserver: Bool
  // The feed queue's alone (allocated once on first active analysis).
  private var pending: [Float] = []
  private var pendingWrite = 0
  private var pendingCount = 0
  private var nextFrame: Int64?
  private var windowed: [Float] = []
  private var real: [Float] = []
  private var imaginary: [Float] = []
  private var power: [Float] = []
  private var bandScratch: [Float] = []
  // Feed queue scratch for rich visualizer extraction (allocated lazily ONLY when richObserverCount > 0).
  private var pendingL: [Float] = []
  private var pendingR: [Float] = []
  private var stereoPendingCount = 0
  private var richBandScratch: [Float] = []
  private var richWaveLScratch: [Float] = []
  private var richWaveRScratch: [Float] = []
  private var richRmsLScratch: Float = 0
  private var richRmsRScratch: Float = 0
  private var richStereoWidthScratch: Float = 0
  private lazy var fft = vDSP.FFT(log2n: vDSP_Length(log2(Double(SpectrumMeter.window))), radix: .radix2, ofType: DSPSplitComplex.self)
  private lazy var hann = vDSP.window(ofType: Float.self, usingSequence: .hanningDenormalized, count: SpectrumMeter.window, isHalfWindow: false)

  // Under the lock: circular ring buffer of steps by the frame each ends at, oldest first, and the clock.
  private var observerCount = 0
  private var richObserverCount = 0
  private var richGeneration: UInt64 = 1
  private var frames: [Int64] = []
  private var bands: [Float] = []
  private var richBandsDb: [Float] = []
  private var richWaveL: [Float] = []
  private var richWaveR: [Float] = []
  private var richRmsL: [Float] = []
  private var richRmsR: [Float] = []
  private var richStereoWidth: [Float] = []
  private var richSlotGeneration: [UInt64] = []
  private var ringHead = 0
  private var ringCount = 0
  private var clock = Clock(frame: 0, rate: 0, sampleRate: 48_000, time: 0)
  /// Diagnostic counter incremented only when rich 64-band + stereo extraction executes.
  private var richStepsAnalyzed: Int = 0

  private struct Clock {
    var frame: Double
    var rate: Double
    var sampleRate: Double
    var time: TimeInterval
  }

  /// When `requireObserver` is true, `analyze` skips FFT work unless at least one observer is registered.
  public init(requireObserver: Bool = false) {
    self.requireObserver = requireObserver
  }

  /// Registers an active 6-band observer (e.g., a visible `PlayingBarsLayerView` display link).
  public func beginObserving() {
    lock.lock()
    observerCount += 1
    lock.unlock()
  }

  /// Unregisters a 6-band observer. When no observers remain, clears stale buffered spectrum frames.
  public func endObserving() {
    lock.lock()
    if observerCount > 0 { observerCount -= 1 }
    if requireObserver && observerCount == 0 && richObserverCount == 0 {
      ringHead = 0
      ringCount = 0
    }
    lock.unlock()
  }

  /// Registers an active rich visualizer / telemetry observer (64 bands + stereo waveforms).
  public func beginRichObserving() {
    lock.lock()
    richObserverCount += 1
    lock.unlock()
  }

  /// Unregisters a rich visualizer / telemetry observer. When the last leaves, invalidates rich slots
  /// and releases rich ring storage without disturbing any active 6-band observer.
  public func endRichObserving() {
    lock.lock()
    if richObserverCount > 0 { richObserverCount -= 1 }
    if richObserverCount == 0 {
      richGeneration &+= 1
      if richGeneration == 0 { richGeneration = 1 }
      richBandsDb.removeAll(keepingCapacity: false)
      richWaveL.removeAll(keepingCapacity: false)
      richWaveR.removeAll(keepingCapacity: false)
      richRmsL.removeAll(keepingCapacity: false)
      richRmsR.removeAll(keepingCapacity: false)
      richStereoWidth.removeAll(keepingCapacity: false)
      richSlotGeneration.removeAll(keepingCapacity: false)
      if requireObserver && observerCount == 0 {
        ringHead = 0
        ringCount = 0
      }
    }
    lock.unlock()
  }

  /// Internal test diagnostic: number of rich analysis steps computed so far.
  internal var analyzedRichStepCount: Int {
    lock.lock()
    defer { lock.unlock() }
    return richStepsAnalyzed
  }

  /// Interleaved stereo frames queued to play from `frame`. A frame other than the one after
  /// the last means the output was flushed: what was measured from there on is dropped.
  public func analyze(_ samples: ArraySlice<Float>, at frame: Int64, sampleRate: Double) {
    lock.lock()
    let active = !requireObserver || observerCount > 0 || richObserverCount > 0
    let collectRich = richObserverCount > 0
    lock.unlock()

    guard active else {
      pendingWrite = 0
      pendingCount = 0
      stereoPendingCount = 0
      nextFrame = nil
      return
    }
    if pending.isEmpty {
      pending = [Float](repeating: 0, count: Self.window)
      windowed = [Float](repeating: 0, count: Self.window)
      real = [Float](repeating: 0, count: Self.window / 2)
      imaginary = [Float](repeating: 0, count: Self.window / 2)
      power = [Float](repeating: 0, count: Self.window / 2)
      bandScratch = [Float](repeating: 0, count: PlayingBarsMotion.bars)
    }
    if collectRich {
      if pendingL.isEmpty {
        pendingL = [Float](repeating: 0, count: Self.window)
        pendingR = [Float](repeating: 0, count: Self.window)
        richBandScratch = [Float](repeating: -120, count: Self.richBandCount)
        richWaveLScratch = [Float](repeating: 0, count: Self.richWaveCount)
        richWaveRScratch = [Float](repeating: 0, count: Self.richWaveCount)
      } else if stereoPendingCount == 0 && pendingCount > 0 {
        pendingL.withUnsafeMutableBufferPointer { $0.update(repeating: 0) }
        pendingR.withUnsafeMutableBufferPointer { $0.update(repeating: 0) }
      }
    } else {
      stereoPendingCount = 0
    }

    if frame != nextFrame {
      pendingWrite = 0
      pendingCount = 0
      stereoPendingCount = 0
      lock.lock()
      var low = 0
      var high = ringCount
      while low < high {
        let middle = (low + high) / 2
        if frames[(ringHead + middle) & (Self.capacity - 1)] > frame {
          high = middle
        } else {
          low = middle + 1
        }
      }
      ringCount = low
      lock.unlock()
    }
    let count = samples.count / 2
    nextFrame = frame + Int64(count)
    var index = samples.startIndex
    var end = frame
    let mask = Self.window - 1
    while index + 1 < samples.endIndex {
      let left = samples[index]
      let right = samples[index + 1]
      pending[pendingWrite] = (left + right) * 0.5
      if collectRich {
        pendingL[pendingWrite] = left
        pendingR[pendingWrite] = right
        if stereoPendingCount < Self.window { stereoPendingCount += 1 }
      }
      pendingWrite = (pendingWrite + 1) & mask
      pendingCount += 1
      index += 2
      end += 1
      if pendingCount == Self.window {
        measure(sampleRate: sampleRate, collectRich: collectRich)
        store(endingAt: end, hasRich: collectRich)
        pendingCount -= Self.hop
      }
    }
  }

  /// Where the output's clock is: `frame` is heard at `time` (`ProcessInfo.systemUptime`), and the clock runs at `rate`.
  public func setClock(frame: Double, rate: Double, sampleRate: Double, at time: TimeInterval) {
    lock.lock()
    clock = Clock(frame: frame, rate: rate, sampleRate: sampleRate, time: time)
    lock.unlock()
  }

  /// Forgets everything, when the output starts over.
  public func reset() {
    pendingWrite = 0
    pendingCount = 0
    stereoPendingCount = 0
    nextFrame = nil
    lock.lock()
    ringHead = 0
    ringCount = 0
    clock.rate = 0
    lock.unlock()
  }

  /// Each band's level in dB, as heard at `time`; nil while the clock is stopped or nothing was measured there.
  public func levels(at time: TimeInterval) -> [Float]? {
    lock.lock()
    defer { lock.unlock() }
    if requireObserver && observerCount == 0 { return nil }
    guard let slot = heardSlotLocked(at: time) else { return nil }
    let base = slot * PlayingBarsMotion.bars
    return Array(bands[base..<(base + PlayingBarsMotion.bars)])
  }

  /// High-resolution 64-band + stereo snapshot as heard at `time`; nil while stopped, unobserved, or unavailable.
  public func richSnapshot(at time: Double) -> RichSpectrumSnapshot? {
    lock.lock()
    defer { lock.unlock() }
    guard richObserverCount > 0, !richSlotGeneration.isEmpty else { return nil }
    guard let slot = heardSlotLocked(at: time) else { return nil }
    guard richSlotGeneration[slot] == richGeneration else { return nil }
    let bandBase = slot * Self.richBandCount
    let waveBase = slot * Self.richWaveCount
    return RichSpectrumSnapshot(
      bandsDb: Array(richBandsDb[bandBase..<(bandBase + Self.richBandCount)]),
      waveL: Array(richWaveL[waveBase..<(waveBase + Self.richWaveCount)]),
      waveR: Array(richWaveR[waveBase..<(waveBase + Self.richWaveCount)]),
      rmsL: richRmsL[slot],
      rmsR: richRmsR[slot],
      stereoWidth: richStereoWidth[slot],
      heardFrame: frames[slot]
    )
  }

  /// Under `lock`: returns the ring buffer slot for the step heard at `time`, or nil.
  private func heardSlotLocked(at time: TimeInterval) -> Int? {
    guard clock.rate > 0, ringCount > 0 else { return nil }
    let heard = Int64(clock.frame + (time - clock.time) * clock.rate * clock.sampleRate)
    // The last step to end by the frame heard, if it ended no more than two steps before it.
    let mask = Self.capacity - 1
    var low = 0
    var high = ringCount
    while low < high {
      let middle = (low + high) / 2
      if frames[(ringHead + middle) & mask] <= heard { low = middle + 1 } else { high = middle }
    }
    guard low > 0 else { return nil }
    let slot = (ringHead + low - 1) & mask
    guard heard - frames[slot] <= Int64(Self.hop * 2) else { return nil }
    return slot
  }

  private func measure(sampleRate: Double, collectRich: Bool) {
    let half = Self.window / 2
    let firstCount = Self.window - pendingWrite
    let secondCount = pendingWrite
    pending.withUnsafeBufferPointer { pendingPointer in
      hann.withUnsafeBufferPointer { hannPointer in
        windowed.withUnsafeMutableBufferPointer { windowedPointer in
          vDSP_vmul(
            pendingPointer.baseAddress! + pendingWrite, 1,
            hannPointer.baseAddress!, 1,
            windowedPointer.baseAddress!, 1,
            vDSP_Length(firstCount)
          )
          if secondCount > 0 {
            vDSP_vmul(
              pendingPointer.baseAddress!, 1,
              hannPointer.baseAddress! + firstCount, 1,
              windowedPointer.baseAddress! + firstCount, 1,
              vDSP_Length(secondCount)
            )
          }
        }
      }
    }
    real.withUnsafeMutableBufferPointer { realPointer in
      imaginary.withUnsafeMutableBufferPointer { imaginaryPointer in
        var split = DSPSplitComplex(realp: realPointer.baseAddress!, imagp: imaginaryPointer.baseAddress!)
        windowed.withUnsafeMutableBytes { bytes in
          vDSP_ctoz(bytes.bindMemory(to: DSPComplex.self).baseAddress!, 2, &split, 1, vDSP_Length(half))
        }
        fft?.forward(input: split, output: &split)
        vDSP.squareMagnitudes(split, result: &power)
      }
    }
    // vDSP's real FFT is twice the DFT; the web's analyser divides that by the window's length.
    let scale = 1 / Float(4 * Self.window * Self.window)
    let binHz = sampleRate / Double(Self.window)
    for band in 0..<PlayingBarsMotion.bars {
      let from = max(1, Int(PlayingBarsMotion.edgesHz[band] / binHz))
      let to = min(half, Int((PlayingBarsMotion.edgesHz[band + 1] / binHz).rounded(.up)))
      var sum: Float = 0
      if from < to {
        for bin in from..<to { sum += power[bin] }
        sum *= scale
      }
      bandScratch[band] = 10 * log10(sum + 1e-12)
    }

    guard collectRich else { return }

    // 64 log-spaced bins across 20 Hz..16 kHz from the SAME FFT `power` array (zero second FFT).
    for i in 0..<Self.richBandCount {
      let fLo = Self.richEdgesHz[i]
      let fHi = Self.richEdgesHz[i + 1]
      let k0 = max(1, Int(floor(fLo / binHz)))
      let k1 = min(half - 1, max(k0, Int(ceil(fHi / binHz))))
      var maxLin: Float = 0
      var sumLin: Float = 0
      let count = k1 - k0 + 1
      for k in k0...k1 {
        let lin = power[k] * scale
        if lin > maxLin { maxLin = lin }
        sumLin += lin
      }
      let maxDb = 10 * log10(maxLin + 1e-12)
      let avgDb = 10 * log10(sumLin / Float(max(1, count)) + 1e-12)
      richBandScratch[i] = maxDb * 0.55 + avgDb * 0.45 + Self.richTiltDb[i]
    }

    // Extract 128-sample zero-crossing stabilized stereo waveform + L/R RMS + mid/side stereo width
    // from the newest half-window (1024 frames = ~21 ms at 48 kHz) of pendingL/pendingR.
    let mask = Self.window - 1
    let recentStart = (pendingWrite + Self.window - Self.hop) & mask
    let searchLimit = Self.hop - Self.richWaveCount * 4
    var triggerOffset = 0
    if searchLimit > 1 {
      var prev = pendingL[recentStart]
      for offset in 1..<searchLimit {
        let curr = pendingL[(recentStart + offset) & mask]
        if prev <= 0 && curr > 0 {
          triggerOffset = offset
          break
        }
        prev = curr
      }
    }
    let stride = 4
    var sumL2: Float = 0
    var sumR2: Float = 0
    var sumMid2: Float = 0
    var sumSide2: Float = 0
    for i in 0..<Self.richWaveCount {
      let idx = (recentStart + triggerOffset + i * stride) & mask
      let l = min(1, max(-1, pendingL[idx]))
      let r = min(1, max(-1, pendingR[idx]))
      richWaveLScratch[i] = l
      richWaveRScratch[i] = r
      sumL2 += l * l
      sumR2 += r * r
      let mid = (l + r) * 0.5
      let side = (l - r) * 0.5
      sumMid2 += mid * mid
      sumSide2 += side * side
    }
    let invN = 1 / Float(Self.richWaveCount)
    richRmsLScratch = min(1, max(0, sqrt(sumL2 * invN) * 2.15))
    richRmsRScratch = min(1, max(0, sqrt(sumR2 * invN) * 2.15))
    let m = sqrt(sumMid2 * invN)
    let s = sqrt(sumSide2 * invN)
    richStereoWidthScratch = (m + s > 1e-5) ? min(1, max(0, (s / (m + s)) * 2.0)) : 0
  }

  private func store(endingAt frame: Int64, hasRich: Bool) {
    lock.lock()
    defer { lock.unlock() }
    guard !requireObserver || observerCount > 0 || richObserverCount > 0 else { return }
    if frames.isEmpty {
      frames = [Int64](repeating: 0, count: Self.capacity)
      bands = [Float](repeating: 0, count: Self.capacity * PlayingBarsMotion.bars)
    }
    let slot: Int
    if ringCount < Self.capacity {
      slot = (ringHead + ringCount) & (Self.capacity - 1)
      ringCount += 1
    } else {
      slot = ringHead
      ringHead = (ringHead + 1) & (Self.capacity - 1)
    }
    frames[slot] = frame
    let base = slot * PlayingBarsMotion.bars
    for band in 0..<PlayingBarsMotion.bars {
      bands[base + band] = bandScratch[band]
    }

    if hasRich && richObserverCount > 0 {
      richStepsAnalyzed += 1
      if richSlotGeneration.isEmpty {
        richBandsDb = [Float](repeating: -120, count: Self.capacity * Self.richBandCount)
        richWaveL = [Float](repeating: 0, count: Self.capacity * Self.richWaveCount)
        richWaveR = [Float](repeating: 0, count: Self.capacity * Self.richWaveCount)
        richRmsL = [Float](repeating: 0, count: Self.capacity)
        richRmsR = [Float](repeating: 0, count: Self.capacity)
        richStereoWidth = [Float](repeating: 0, count: Self.capacity)
        richSlotGeneration = [UInt64](repeating: 0, count: Self.capacity)
      }
      let bandBase = slot * Self.richBandCount
      for i in 0..<Self.richBandCount {
        richBandsDb[bandBase + i] = richBandScratch[i]
      }
      let waveBase = slot * Self.richWaveCount
      for i in 0..<Self.richWaveCount {
        richWaveL[waveBase + i] = richWaveLScratch[i]
        richWaveR[waveBase + i] = richWaveRScratch[i]
      }
      richRmsL[slot] = richRmsLScratch
      richRmsR[slot] = richRmsRScratch
      richStereoWidth[slot] = richStereoWidthScratch
      richSlotGeneration[slot] = richGeneration
    } else if !richSlotGeneration.isEmpty {
      richSlotGeneration[slot] = 0
    }
  }
}
