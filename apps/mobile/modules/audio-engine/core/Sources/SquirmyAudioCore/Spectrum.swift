import Accelerate
import Foundation

/**
 * What the playing bars hear: the loudness of six bands of what the engine queues, kept on the
 * output's timeline so the bars move with the frame being heard, AirPlay's seconds of lead
 * included. The engine hands it every frame it queues (`analyze`) and where its clock is on
 * each step (`setClock`); the bars read it from the main thread (`levels`).
 *
 * Each step of `hop` frames is a 2048-frame Hann window of the mono mix, as the web app's
 * analyser reads (`apps/web/src/player/visualizer.ts`), summed as power into `PlayingBarsMotion`'s
 * bands.
 */
final class SpectrumMeter {
  static let window = 2048
  static let hop = 1024
  /// About 20 seconds of steps at 48 kHz: more than AirPlay renders ahead. Power of two for ring masking.
  private static let capacity = 1024

  private let lock = NSLock()
  private let requireObserver: Bool
  // The feed queue's alone (allocated once on first active analysis).
  private var pending: [Float] = []
  private var visualizer: VisualizerAnalyzer?
  private var studio: StudioMeter?
  private var pendingWrite = 0
  private var pendingCount = 0
  private var nextFrame: Int64?
  private var windowed: [Float] = []
  private var real: [Float] = []
  private var imaginary: [Float] = []
  private var power: [Float] = []
  private var bandScratch: [Float] = []
  private lazy var fft = vDSP.FFT(log2n: vDSP_Length(log2(Double(SpectrumMeter.window))), radix: .radix2, ofType: DSPSplitComplex.self)
  private lazy var hann = vDSP.window(ofType: Float.self, usingSequence: .hanningDenormalized, count: SpectrumMeter.window, isHalfWindow: false)
  // Under the lock: circular ring buffer of steps by the frame each ends at, oldest first, and the clock.
  private var observerCount = 0
  private var visualizerCount = 0
  private var studioCount = 0
  private var details: [VisualizerFrame?] = []
  private var frames: [Int64] = []
  private var bands: [Float] = []
  private var ringHead = 0
  private var ringCount = 0
  private var clock = Clock(frame: 0, rate: 0, sampleRate: 48_000, time: 0)

  private struct Clock {
    var frame: Double
    var rate: Double
    var sampleRate: Double
    var time: TimeInterval
  }

  /// When `requireObserver` is true, `analyze` skips FFT work unless at least one observer is registered.
  init(requireObserver: Bool = false) {
    self.requireObserver = requireObserver
  }

  /// Expensive K-weighting and oversampling are only needed for a local Studio Scope.
  func observeStudio(_ enabled: Bool) {
    lock.lock()
    studioCount = max(0, studioCount + (enabled ? 1 : -1))
    lock.unlock()
  }

  /// Registers an active observer (e.g., a visible `PlayingBarsLayerView` display link).
  func beginObserving(visualizer: Bool = false) {
    lock.lock()
    if visualizer { visualizerCount += 1 }
    observerCount += 1
    lock.unlock()
  }

  /// Unregisters an observer. When the last observer leaves, clears stale buffered spectrum frames.
  func endObserving(visualizer: Bool = false) {
    lock.lock()
    if visualizer, visualizerCount > 0 {
      visualizerCount -= 1
      if visualizerCount == 0 { details = [] }
    }
    if observerCount > 0 { observerCount -= 1 }
    if requireObserver && observerCount == 0 {
      ringHead = 0
      ringCount = 0
    }
    lock.unlock()
  }

  /// Interleaved stereo frames queued to play from `frame`. A frame other than the one after
  /// the last means the output was flushed: what was measured from there on is dropped.
  func analyze(_ samples: ArraySlice<Float>, at frame: Int64, sampleRate: Double) {
    lock.lock()
    let active = !requireObserver || observerCount > 0
    let detailed = visualizerCount > 0
    let scope = detailed && studioCount > 0
    lock.unlock()
    if !detailed { visualizer = nil }
    if !scope { studio = nil }
    guard active else {
      pendingWrite = 0
      pendingCount = 0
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
    if frame != nextFrame {
      pendingWrite = 0
      pendingCount = 0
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
    if scope, studio?.rate != sampleRate || nextFrame != frame { studio = StudioMeter(rate: sampleRate) }
    if detailed, visualizer == nil || nextFrame != frame { visualizer = VisualizerAnalyzer() }
    let count = samples.count / 2
    nextFrame = frame + Int64(count)
    var index = samples.startIndex
    var end = frame
    let mask = Self.window - 1
    while index + 1 < samples.endIndex {
      studio?.append(samples[index], samples[index + 1])
      visualizer?.append(samples[index], samples[index + 1], at: pendingWrite)
      pending[pendingWrite] = (samples[index] + samples[index + 1]) * 0.5
      pendingWrite = (pendingWrite + 1) & mask
      pendingCount += 1
      index += 2
      end += 1
      if pendingCount == Self.window {
        measure(sampleRate: sampleRate)
        var detail = visualizer?.measure(power: power, sampleRate: sampleRate, scale: Self.scale)
        detail?.studio = studio?.read()
        store(endingAt: end, detail: detail)
        pendingCount -= Self.hop
      }
    }
  }

  /// Where the output's clock is: `frame` is heard at `time` (`ProcessInfo.systemUptime`), and the clock runs at `rate`.
  func setClock(frame: Double, rate: Double, sampleRate: Double, at time: TimeInterval) {
    lock.lock()
    clock = Clock(frame: frame, rate: rate, sampleRate: sampleRate, time: time)
    lock.unlock()
  }

  /// Forgets everything, when the output starts over.
  func reset() {
    pendingWrite = 0
    pendingCount = 0
    nextFrame = nil
    visualizer = nil
    studio = nil
    lock.lock()
    ringHead = 0
    ringCount = 0
    clock.rate = 0
    lock.unlock()
  }

  /// Each band's level in dB, as heard at `time`; nil while the clock is stopped or nothing was measured there.
  func levels(at time: TimeInterval) -> [Float]? {
    lock.lock()
    defer { lock.unlock() }
    guard let slot = heardSlot(at: time) else { return nil }
    let base = slot * PlayingBarsMotion.bars
    return Array(bands[base..<(base + PlayingBarsMotion.bars)])
  }

  func visualizerFrame(at time: TimeInterval) -> VisualizerFrame? {
    lock.lock()
    defer { lock.unlock() }
    guard !details.isEmpty, let slot = heardSlot(at: time) else { return nil }
    return details[slot]
  }

  /// Called with the lock held by either observer.
  private func heardSlot(at time: TimeInterval) -> Int? {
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

  // vDSP's real FFT is twice the DFT. Normalize its power by the squared window length.
  private static let scale = 1 / Float(4 * window * window)

  private func measure(sampleRate: Double) {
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
    let binHz = sampleRate / Double(Self.window)
    for band in 0..<PlayingBarsMotion.bars {
      let from = max(1, Int(PlayingBarsMotion.edgesHz[band] / binHz))
      let to = min(half, Int((PlayingBarsMotion.edgesHz[band + 1] / binHz).rounded(.up)))
      var sum: Float = 0
      if from < to {
        for bin in from..<to { sum += power[bin] }
        sum *= Self.scale
      }
      bandScratch[band] = 10 * log10(sum + 1e-12)
    }
  }

  private func store(endingAt frame: Int64, detail: VisualizerFrame?) {
    lock.lock()
    defer { lock.unlock() }
    guard !requireObserver || observerCount > 0 else { return }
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
    if visualizerCount > 0 {
      if details.isEmpty { details = Array(repeating: nil, count: Self.capacity) }
      details[slot] = detail
    }
    frames[slot] = frame
    let base = slot * PlayingBarsMotion.bars
    for band in 0..<PlayingBarsMotion.bars {
      bands[base + band] = bandScratch[band]
    }
  }
}
