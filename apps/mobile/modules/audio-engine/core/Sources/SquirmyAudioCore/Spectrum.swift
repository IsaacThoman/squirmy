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
  /// About 20 seconds of steps at 48 kHz: more than AirPlay renders ahead.
  private static let capacity = 1024

  private let lock = NSLock()
  // The feed queue's alone.
  private var pending: [Float] = []
  private var nextFrame: Int64?
  private lazy var fft = vDSP.FFT(log2n: vDSP_Length(log2(Double(SpectrumMeter.window))), radix: .radix2, ofType: DSPSplitComplex.self)
  private lazy var hann = vDSP.window(ofType: Float.self, usingSequence: .hanningDenormalized, count: SpectrumMeter.window, isHalfWindow: false)
  // Under the lock: steps by the frame each ends at, oldest first, and the clock.
  private var frames: [Int64] = []
  private var bands: [[Float]] = []
  private var clock = Clock(frame: 0, rate: 0, sampleRate: 48_000, time: 0)

  private struct Clock {
    var frame: Double
    var rate: Double
    var sampleRate: Double
    var time: TimeInterval
  }

  /// Interleaved stereo frames queued to play from `frame`. A frame other than the one after
  /// the last means the output was flushed: what was measured from there on is dropped.
  func analyze(_ samples: ArraySlice<Float>, at frame: Int64, sampleRate: Double) {
    if frame != nextFrame {
      pending.removeAll(keepingCapacity: true)
      lock.lock()
      if let first = frames.firstIndex(where: { $0 > frame }) {
        frames.removeSubrange(first...)
        bands.removeSubrange(first...)
      }
      lock.unlock()
    }
    let count = samples.count / 2
    nextFrame = frame + Int64(count)
    var index = samples.startIndex
    var end = frame
    while index + 1 < samples.endIndex {
      pending.append((samples[index] + samples[index + 1]) * 0.5)
      index += 2
      end += 1
      if pending.count == Self.window {
        store(measure(sampleRate: sampleRate), endingAt: end)
        pending.removeFirst(Self.hop)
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
    pending.removeAll(keepingCapacity: true)
    nextFrame = nil
    lock.lock()
    frames.removeAll()
    bands.removeAll()
    clock.rate = 0
    lock.unlock()
  }

  /// Each band's level in dB, as heard at `time`; nil while the clock is stopped or nothing was measured there.
  func levels(at time: TimeInterval) -> [Float]? {
    lock.lock()
    defer { lock.unlock() }
    guard clock.rate > 0 else { return nil }
    let heard = Int64(clock.frame + (time - clock.time) * clock.rate * clock.sampleRate)
    // The last step to end by the frame heard, if it ended no more than two steps before it.
    var low = 0
    var high = frames.count
    while low < high {
      let middle = (low + high) / 2
      if frames[middle] <= heard { low = middle + 1 } else { high = middle }
    }
    guard low > 0, heard - frames[low - 1] <= Int64(Self.hop * 2) else { return nil }
    return bands[low - 1]
  }

  private func measure(sampleRate: Double) -> [Float] {
    let half = Self.window / 2
    var windowed = vDSP.multiply(pending, hann)
    var real = [Float](repeating: 0, count: half)
    var imaginary = [Float](repeating: 0, count: half)
    var power = [Float](repeating: 0, count: half)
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
    return (0..<PlayingBarsMotion.bars).map { band in
      let from = max(1, Int(PlayingBarsMotion.edgesHz[band] / binHz))
      let to = min(half, Int((PlayingBarsMotion.edgesHz[band + 1] / binHz).rounded(.up)))
      let sum = from < to ? power[from..<to].reduce(0, +) * scale : 0
      return 10 * log10(sum + 1e-12)
    }
  }

  private func store(_ levels: [Float], endingAt frame: Int64) {
    lock.lock()
    frames.append(frame)
    bands.append(levels)
    if frames.count > Self.capacity {
      frames.removeFirst(frames.count - Self.capacity)
      bands.removeFirst(bands.count - Self.capacity)
    }
    lock.unlock()
  }
}
