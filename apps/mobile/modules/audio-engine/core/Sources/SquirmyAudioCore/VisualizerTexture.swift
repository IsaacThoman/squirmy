import Foundation

/// RGBA8 data texture shared with the WebGL and GLES renderers. The first two rows are
/// frequency (current, peak) and waveform (left, right). Rasterize the XY trace once per
/// frame rather than searching all 255 segments for every pixel on a TV.
final class VisualizerTexture {
  private(set) var pixels = [UInt8](repeating: 0, count: 256 * 258 * 4)
  private var historyAge: Float = 0
  private var wasRidge = false
  private var peaks = [Float](repeating: 0, count: 64)

  func update(_ input: VisualizerFrame, seconds: Float, mode: Int) {
    for band in input.bands.indices {
      let level = input.bands[band]
      peaks[band] = max(level, peaks[band] - seconds * 0.56)
      for index in (band * 4)..<(band * 4 + 4) {
        pixels[index * 4] = byte(level)
        pixels[index * 4 + 1] = byte(peaks[band])
      }
    }
    // Ridge uses rows 2...65 of blue as a scrolling spectrogram at 15 Hz.
    if mode == 3 {
      historyAge += seconds
      if !wasRidge {
        for y in 2...65 {
          for x in 0..<64 { pixels[(256 * y + x) * 4 + 2] = 0 }
        }
        historyAge = 1 / 15
      }
      if historyAge >= 1 / 15 {
        historyAge.formTruncatingRemainder(dividingBy: 1 / 15)
        for y in stride(from: 65, through: 3, by: -1) {
          for x in 0..<64 {
            let offset = (256 * y + x) * 4 + 2
            pixels[offset] = pixels[offset - 1024]
          }
        }
        for x in 0..<64 { pixels[2048 + x * 4 + 2] = byte(input.bands[x]) }
      }
    }
    wasRidge = mode == 3
    guard mode == 2 else { return }
    _ = pixels.withUnsafeMutableBytes { bytes in
      memset(bytes.baseAddress! + 2048, 0, bytes.count - 2048)
    }
    let gain = min(64, 0.4 / max(0.005, input.leftRms, input.rightRms))
    var x = 0, y = 0
    for index in 0..<256 {
      let left = input.stereo[2 * index] * gain
      let right = input.stereo[2 * index + 1] * gain
      let offset = (256 + index) * 4
      pixels[offset] = byte(0.5 + left * 0.5)
      pixels[offset + 1] = byte(0.5 + right * 0.5)
      let nextX = Int(byte(0.5 + (left - right) * 0.25))
      let nextY = Int(byte(0.5 + (left + right) * 0.25))
      if index > 0 {
        let dx = nextX - x, dy = nextY - y
        let steps = max(1, abs(dx), abs(dy))
        for step in 0...steps {
          let column = x + step * dx / steps, row = 2 + y + step * dy / steps
          pixels[(row * 256 + column) * 4] = 255
        }
      }
      x = nextX
      y = nextY
    }
  }

  private func byte(_ value: Float) -> UInt8 {
    UInt8(min(255, max(0, value * 255 + 0.5)))
  }
}
