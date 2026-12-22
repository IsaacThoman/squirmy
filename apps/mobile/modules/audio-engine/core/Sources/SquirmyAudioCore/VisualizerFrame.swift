import Foundation

/// One hop of the local meter. Only the normalized summary leaves the device; raw stereo PCM
/// stays strictly local so native visualizers (e.g. MilkDrop on Apple TV) can read exact waveforms.
struct VisualizerFrame {
  static let pcmSampleCount = 1024

  var bands = [Float](repeating: 0, count: 64)
  var onset: Float = 0
  var centroid: Float = 0
  var width: Float = 0
  var leftRms: Float = 0
  var rightRms: Float = 0
  /// Latest chronological 1024 stereo samples for local playback; empty for remote frames.
  var pcmLeft: [Float] = []
  var pcmRight: [Float] = []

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

/// Lives on the feed queue. Reuses the playing bars' FFT and keeps a 1024-sample stereo PCM
/// circular buffer (exact hop length) for both stereo RMS/width and local MilkDrop waveforms.
final class VisualizerAnalyzer {
  private static let pcmCount = VisualizerFrame.pcmSampleCount
  private static let pcmMask = VisualizerFrame.pcmSampleCount - 1
  private static let rmsWindow = 256
  private var pcmLeft = [Float](repeating: 0, count: VisualizerFrame.pcmSampleCount)
  private var pcmRight = [Float](repeating: 0, count: VisualizerFrame.pcmSampleCount)
  private var pcmWrite = 0
  private var ceiling: Float = -50
  private var previous = [Float](repeating: 0, count: 64)
  private static let edges = (0...64).map { 20 * pow(800, Double($0) / 64) }

  func append(_ left: Float, _ right: Float, at index: Int) {
    let slot = index & Self.pcmMask
    pcmLeft[slot] = left
    pcmRight[slot] = right
    pcmWrite = (slot + 1) & Self.pcmMask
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

    // Stereo RMS and width over the latest 256 stereo pairs.
    var side: Float = 0
    var mid: Float = 0
    let rmsStart = (pcmWrite - Self.rmsWindow) & Self.pcmMask
    for offset in 0..<Self.rmsWindow {
      let slot = (rmsStart + offset) & Self.pcmMask
      let l = pcmLeft[slot], r = pcmRight[slot]
      side += (l - r) * (l - r)
      mid += (l + r) * (l + r)
      result.leftRms += l * l
      result.rightRms += r * r
    }
    result.leftRms = min(1, sqrt(result.leftRms / Float(Self.rmsWindow)))
    result.rightRms = min(1, sqrt(result.rightRms / Float(Self.rmsWindow)))
    result.width = sqrt(side / max(1e-10, mid + side))

    // Export chronological 1024-sample stereo PCM for local visualizers (never serialized to remote).
    var leftOut = [Float](repeating: 0, count: Self.pcmCount)
    var rightOut = [Float](repeating: 0, count: Self.pcmCount)
    let tail = Self.pcmCount - pcmWrite
    leftOut.withUnsafeMutableBufferPointer { dst in
      pcmLeft.withUnsafeBufferPointer { src in
        dst.baseAddress!.update(from: src.baseAddress! + pcmWrite, count: tail)
        if pcmWrite > 0 {
          (dst.baseAddress! + tail).update(from: src.baseAddress!, count: pcmWrite)
        }
      }
    }
    rightOut.withUnsafeMutableBufferPointer { dst in
      pcmRight.withUnsafeBufferPointer { src in
        dst.baseAddress!.update(from: src.baseAddress! + pcmWrite, count: tail)
        if pcmWrite > 0 {
          (dst.baseAddress! + tail).update(from: src.baseAddress!, count: pcmWrite)
        }
      }
    }
    result.pcmLeft = leftOut
    result.pcmRight = rightOut
    return result
  }
}
