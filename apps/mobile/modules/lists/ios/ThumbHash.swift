// Port of Evan Wallace's ThumbHash JavaScript reference implementation (MIT).
// Copyright (c) 2023 Evan Wallace
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import Foundation
#if canImport(UIKit)
import UIKit
#endif

enum ThumbHash {
  private typealias Frequency = (x: Int, y: Int)

  static func rgba(fromBase64 hash: String) -> (width: Int, height: Int, rgba: [UInt8])? {
    let length = hash.utf8.count
    // Even the largest hash fits in 36 base64 characters.
    guard (8...36).contains(length), length % 4 != 1 else { return nil }
    let padded = hash + String(repeating: "=", count: (4 - length % 4) % 4)
    guard let data = Data(base64Encoded: padded),
          data.count >= 5, data.base64EncodedString() == padded else { return nil }
    let bytes = Array(data)

    let header24 = Int(bytes[0]) | (Int(bytes[1]) << 8) | (Int(bytes[2]) << 16)
    let header16 = Int(bytes[3]) | (Int(bytes[4]) << 8)
    let hasAlpha = (header24 & 0x800000) != 0
    let isLandscape = (header16 & 0x8000) != 0
    let longSide = hasAlpha ? 5 : 7
    let shortSide = header16 & 7
    guard (1...longSide).contains(shortSide) else { return nil }
    let lx = isLandscape ? longSide : shortSide
    let ly = isLandscape ? shortSide : longSide

    // The reference uses the unclamped frequencies for the output aspect ratio.
    let ratio = Double(lx) / Double(ly)
    let width = Int((ratio > 1 ? 32 : 32 * ratio).rounded())
    let height = Int((ratio > 1 ? 32 / ratio : 32).rounded())
    let luma = frequencies(max(3, lx), max(3, ly))
    let chroma = frequencies(3, 3)
    let alpha = hasAlpha ? frequencies(5, 5) : []

    let offset = hasAlpha ? 6 : 5
    let count = luma.count + 2 * chroma.count + alpha.count
    guard bytes.count == offset + (count + 1) / 2 else { return nil }
    var nibbleIndex = 0
    func readCoefficients(_ count: Int, scale: Double) -> [Double] {
      (0..<count).map { _ in
        let packed = bytes[offset + nibbleIndex / 2]
        let nibble = (packed >> ((nibbleIndex & 1) * 4)) & 15
        nibbleIndex += 1
        return (Double(nibble) / 7.5 - 1) * scale
      }
    }

    let lDC = Double(header24 & 63) / 63
    let pDC = Double((header24 >> 6) & 63) / 31.5 - 1
    let qDC = Double((header24 >> 12) & 63) / 31.5 - 1
    let aDC = hasAlpha ? Double(bytes[5] & 15) / 15 : 1
    let lAC = readCoefficients(luma.count, scale: Double((header24 >> 18) & 31) / 31)
    // Boost chroma to compensate for quantization, as in the reference.
    let pAC = readCoefficients(chroma.count, scale: Double((header16 >> 3) & 63) / 63 * 1.25)
    let qAC = readCoefficients(chroma.count, scale: Double((header16 >> 9) & 63) / 63 * 1.25)
    let aAC = hasAlpha ? readCoefficients(alpha.count, scale: Double(bytes[5] >> 4) / 15) : []

    let fx = cosineTable(size: width, count: max(lx, hasAlpha ? 5 : 3))
    let fy = cosineTable(size: height, count: max(ly, hasAlpha ? 5 : 3), scale: 2)
    var rgba = [UInt8](repeating: 0, count: width * height * 4)
    var index = 0
    for yBasis in fy {
      for xBasis in fx {
        var l = lDC, p = pDC, q = qDC, a = aDC
        for (i, f) in luma.enumerated() {
          l += lAC[i] * xBasis[f.x] * yBasis[f.y]
        }
        for (i, f) in chroma.enumerated() {
          let basis = xBasis[f.x] * yBasis[f.y]
          p += pAC[i] * basis
          q += qAC[i] * basis
        }
        for (i, f) in alpha.enumerated() {
          a += aAC[i] * xBasis[f.x] * yBasis[f.y]
        }

        let b = l - (2.0 / 3.0) * p
        let r = (3 * l - b + q) / 2
        rgba[index] = pixelByte(r)
        rgba[index + 1] = pixelByte(r - q)
        rgba[index + 2] = pixelByte(b)
        rgba[index + 3] = pixelByte(a)
        index += 4
      }
    }
    return (width, height, rgba)
  }

  private static func frequencies(_ nx: Int, _ ny: Int) -> [Frequency] {
    var result: [Frequency] = []
    for y in 0..<ny {
      var x = y == 0 ? 1 : 0
      while x * ny < nx * (ny - y) {
        result.append((x, y))
        x += 1
      }
    }
    return result
  }

  private static func cosineTable(size: Int, count: Int, scale: Double = 1) -> [[Double]] {
    (0..<size).map { pixel in
      let angle = Double.pi / Double(size) * (Double(pixel) + 0.5)
      return (0..<count).map { cos(angle * Double($0)) * scale }
    }
  }

  private static func pixelByte(_ value: Double) -> UInt8 {
    // UInt8 truncates like the reference's Uint8Array.
    UInt8(max(0, 255 * min(1, value)))
  }
}

#if canImport(UIKit)
extension ThumbHash {
  static func image(fromBase64 hash: String) -> UIImage? {
    guard let decoded = rgba(fromBase64: hash),
          let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    var pixels = decoded.rgba
    for i in stride(from: 0, to: pixels.count, by: 4) {
      let alpha = Int(pixels[i + 3])
      if alpha == 255 { continue }
      for channel in i..<(i + 3) {
        pixels[channel] = UInt8((Int(pixels[channel]) * alpha + 127) / 255)
      }
    }
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
      .union(.byteOrder32Big)
    guard let provider = CGDataProvider(data: Data(pixels) as CFData),
          let image = CGImage(
            width: decoded.width, height: decoded.height,
            bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: decoded.width * 4,
            space: colorSpace, bitmapInfo: bitmapInfo, provider: provider,
            decode: nil, shouldInterpolate: true, intent: .defaultIntent
          ) else { return nil }
    return UIImage(cgImage: image, scale: 1, orientation: .up)
  }
}
#endif
