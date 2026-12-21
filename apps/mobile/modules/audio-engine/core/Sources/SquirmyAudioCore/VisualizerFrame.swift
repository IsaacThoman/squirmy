import Foundation

/// One hop of the local meter. Only the normalized summary leaves the device.
struct VisualizerFrame {
  var bands = [Float](repeating: 0, count: 64)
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

/// Filter only the displayed audio. Each trail follows the new row before it,
/// with twice the response time, so the GPU never needs a feedback texture.
func smoothVisualizerAudio(_ u: inout [Float], previous: [Float]?) {
  let dt = u[2] - (previous?[2] ?? u[2])
  let sameScene = u[29] > 0 && u[29] == previous?[29]
  guard let previous, sameScene, dt > 0, dt <= 0.25 else {
    // A paused redraw can change the shade or levels without moving the scene.
    u[7] = sameScene && dt == 0 ? (previous?[7] ?? 0) : 0
    for i in 96..<288 { u[i] = u[i - 64] }
    return
  }
  let attack = exp(-dt / 0.025)
  let release = exp(-dt / 0.12)
  for i in 20..<27 {
    let value = u[i]
    u[i] = value + (previous[i] - value) * (value > previous[i] ? attack : release)
  }
  u[7] = previous[7] + dt * (0.75 * u[21] + 0.5 * u[24])

  let rise = exp(-dt / 0.012)
  let fall = exp(-dt / 0.085)
  let medium = exp(-dt / 0.17)
  let slow = exp(-dt / 0.34)
  for i in 32..<96 {
    let value = u[i]
    let live = value + (previous[i] - value) * (value > previous[i] ? rise : fall)
    let first = live + (previous[i + 64] - live) * fall
    let second = first + (previous[i + 128] - first) * medium
    u[i] = live
    u[i + 64] = first
    u[i + 128] = second
    u[i + 192] = second + (previous[i + 192] - second) * slow
  }
}

/// Lives on the feed queue. Reuse the playing bars' FFT and keep only the latest 256 stereo
/// pairs of each step for the stereo summary. The circular buffer wraps at every step boundary.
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
    return result
  }
}
