import Foundation

/// One hop of the local meter. Only the normalized summary leaves the device.
struct VisualizerFrame {
  var bands = [Float](repeating: 0, count: 64)
  var stereo = [Float](repeating: 0, count: 512)
  var studio: [Float]?
  var onset: Float = 0
  var centroid: Float = 0
  var width: Float = 0
  var leftRms: Float = 0
  var rightRms: Float = 0

  var sub: Float { bands[0..<11].max() ?? 0 }
  var bass: Float { bands[11..<24].max() ?? 0 }
  var mid: Float { bands[24..<45].max() ?? 0 }
  var vocal: Float { bands[26..<49].max() ?? 0 }
  var high: Float { bands[45..<64].max() ?? 0 }

  var summary: [Double] {
    let pairs = stride(from: 0, to: 64, by: 2).map { max(bands[$0], bands[$0 + 1]) }
    return (pairs + [bass, mid, high, onset, leftRms, rightRms, width, centroid]).map(Double.init)
  }

  init() {}

  init?(remote values: [Double]?) {
    guard let values, values.count == 40, values.allSatisfy({ (0...1).contains($0) }) else { return nil }
    for index in bands.indices { bands[index] = Float(values[index / 2]) }
    onset = Float(values[35])
    leftRms = Float(values[36])
    rightRms = Float(values[37])
    width = Float(values[38])
    centroid = Float(values[39])
  }
}

/// Lives on the feed queue. Reuse the playing bars' FFT and keep only the latest 256 stereo
/// pairs of each step for the scope. The circular buffer wraps at every step boundary.
final class VisualizerAnalyzer {
  private var stereo = [Float](repeating: 0, count: 512)
  private var ceiling: Float = -50
  private var previous = [Float](repeating: 0, count: 64)
  private static let edges = (0...64).map { 20 * pow(800, Double($0) / 64) }

  func append(_ left: Float, _ right: Float, at index: Int) {
    let offset = (index & 255) * 2
    stereo[offset] = left
    stereo[offset + 1] = right
  }

  func measure(power: [Float], sampleRate: Double, scale: Float) -> VisualizerFrame {
    let binHz = sampleRate / Double(SpectrumMeter.window)
    var result = VisualizerFrame()
    ceiling = max(-50, ceiling - 3 * Float(Double(SpectrumMeter.hop) / sampleRate))
    var weight: Float = 0
    for index in result.bands.indices {
      let from = max(1, Int(Self.edges[index] / binHz))
      let to = min(power.count, Int(ceil(Self.edges[index + 1] / binHz)))
      var sum: Float = 0
      if from < to {
        for bin in from..<to { sum += power[bin] }
      }
      let magnitude = sqrt(sum * scale)
      result.centroid += magnitude * Float(index) / 63
      weight += magnitude
      let level = 10 * log10(sum * scale + 1e-12)
      result.bands[index] = level
      ceiling = max(ceiling, level)
    }
    result.centroid /= max(weight, 1e-8)
    for index in result.bands.indices {
      let value = max(0, 1 + (result.bands[index] - ceiling) / 48)
      result.onset += max(0, value - previous[index])
      result.bands[index] = value
      previous[index] = value
    }
    result.onset = min(1, result.onset / 5)
    var side: Float = 0
    var mid: Float = 0
    for offset in stride(from: 0, to: stereo.count, by: 2) {
      let l = stereo[offset], r = stereo[offset + 1]
      side += (l - r) * (l - r)
      mid += (l + r) * (l + r)
      result.leftRms += l * l
      result.rightRms += r * r
    }
    result.leftRms = min(1, sqrt(result.leftRms / 256))
    result.rightRms = min(1, sqrt(result.rightRms / 256))
    result.width = sqrt(side / max(1e-10, mid + side))
    result.stereo = stereo
    return result
  }
}

/// Studio Scope measures the interleaved PCM queued after EQ and limiting. Momentary
/// loudness is the sum of K-weighted channel powers over a sliding 400 ms. The peak is
/// measured across the same interval with the limiter's four-phase interpolator.
final class StudioMeter {
  let rate: Double
  private var shelf: WeightingStage
  private var highPass: WeightingStage
  private var power: [Double]
  private var sum = 0.0
  private var index = 0
  private let detector: Limiter
  private var samples = [Float](repeating: 0, count: (SpectrumMeter.hop + 15) * 2)
  private var cursor = 30
  private var peaks: [Float]
  private var lastPeak = 0
  private var full = false

  init(rate: Double) {
    self.rate = rate
    shelf = WeightingStage(rate, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585)
    highPass = WeightingStage(rate, 1, -2, 1, -1.99004745483398, 0.99007225036621)
    power = [Double](repeating: 0, count: max(1, Int((rate * 0.4).rounded())))
    detector = Limiter(sampleRate: rate)
    peaks = [Float](repeating: 0, count: max(1, Int(ceil(rate * 0.4 / Double(SpectrumMeter.hop)))))
  }

  func append(_ left: Float, _ right: Float) {
    let filtered = highPass.process(shelf.process(SIMD2(Double(left), Double(right))))
    let energy = (filtered * filtered).sum()
    sum += energy - power[index]
    power[index] = energy
    index += 1
    if index == power.count { index = 0; full = true }

    samples[cursor] = left
    samples[cursor + 1] = right
    cursor += 2
    if cursor == samples.count {
      peaks[lastPeak] = detector.truePeaks(samples, SpectrumMeter.hop).max() ?? 0
      lastPeak = (lastPeak + 1) % peaks.count
      // Fifteen preceding frames supply the 16 taps at the boundary without zero padding.
      for i in 0..<30 { samples[i] = samples[cursor - 30 + i] }
      cursor = 30
    }
  }

  func read() -> [Float]? {
    guard full else { return nil }
    let lufs = -0.691 + 10 * log10(max(1e-12, sum / Double(power.count)))
    let peakDb = 20 * log10(max(1e-6, peaks.max() ?? 0))
    return [Float(lufs), peakDb, 1, 0]
  }
}

/// ITU-R BS.1770 Annex 1, Tables 1 and 2. Transform the 48 kHz reference coefficients
/// to the output sample rate by substituting the bilinear transform for one sample delay.
private struct WeightingStage {
  private let b0, b1, b2, a1, a2: Double
  private var z1 = SIMD2<Double>.zero
  private var z2 = SIMD2<Double>.zero

  init(_ rate: Double, _ b0: Double, _ b1: Double, _ b2: Double, _ a1: Double, _ a2: Double) {
    let t = (48_000 - rate) / (48_000 + rate)
    let t2 = t * t
    let denominator = 1 + a1 * t + a2 * t2
    self.b0 = (b0 + b1 * t + b2 * t2) / denominator
    self.b1 = (2 * t * (b0 + b2) + b1 * (1 + t2)) / denominator
    self.b2 = (b0 * t2 + b1 * t + b2) / denominator
    self.a1 = (2 * t * (1 + a2) + a1 * (1 + t2)) / denominator
    self.a2 = (t2 + a1 * t + a2) / denominator
  }

  mutating func process(_ input: SIMD2<Double>) -> SIMD2<Double> {
    let output = input * b0 + z1
    z1 = input * b1 - output * a1 + z2
    z2 = input * b2 - output * a2
    return output
  }
}
