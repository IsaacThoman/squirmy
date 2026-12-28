import Foundation

/**
 * ThumbHash decoding (Evan Wallace's algorithm, as the `thumbhash` package the server encodes
 * with): a cover's few-byte placeholder decoded to at most 32×32 RGBA pixels.
 */
public struct RGBAImage: Sendable, Equatable {
  public var width: Int
  public var height: Int
  /// Row-major RGBA bytes, `width × height × 4`.
  public var pixels: [UInt8]

  public init(width: Int, height: Int, pixels: [UInt8]) {
    self.width = width
    self.height = height
    self.pixels = pixels
  }

  public func pixel(x: Int, y: Int) -> RGB {
    guard width > 0, height > 0 else { return RGB(0, 0, 0) }
    let at = (min(max(y, 0), height - 1) * width + min(max(x, 0), width - 1)) * 4
    guard at >= 0, at + 2 < pixels.count else { return RGB(0, 0, 0) }
    return RGB(pixels[at], pixels[at + 1], pixels[at + 2])
  }
}

public enum ThumbHash {
  /// The image of a base64 ThumbHash (standard or URL-safe, padding optional); nil for one that does not decode.
  public static func decode(base64: String) -> RGBAImage? {
    guard let bytes = base64Bytes(base64) else { return nil }
    return decode(bytes)
  }

  public static func decode(_ hash: [UInt8]) -> RGBAImage? {
    // The header alone is five bytes.
    guard hash.count >= 5 else { return nil }
    let header24 = Int(hash[0]) | Int(hash[1]) << 8 | Int(hash[2]) << 16
    let header16 = Int(hash[3]) | Int(hash[4]) << 8
    let lDC = Double(header24 & 63) / 63
    let pDC = Double((header24 >> 6) & 63) / 31.5 - 1
    let qDC = Double((header24 >> 12) & 63) / 31.5 - 1
    let lScale = Double((header24 >> 18) & 31) / 31
    let hasAlpha = (header24 >> 23) != 0
    let pScale = Double((header16 >> 3) & 63) / 63
    let qScale = Double((header16 >> 9) & 63) / 63
    let isLandscape = (header16 >> 15) != 0
    let longSide = hasAlpha ? 5 : 7
    let shortSide = header16 & 7
    guard (1...longSide).contains(shortSide) else { return nil }
    let lx = max(3, isLandscape ? longSide : shortSide)
    let ly = max(3, isLandscape ? shortSide : longSide)
    if hasAlpha && hash.count < 6 { return nil }
    let aDC = hasAlpha ? Double(hash[5] & 15) / 15 : 1
    let aScale = hasAlpha ? Double(hash[5] >> 4) / 15 : 0

    // The varying factors, saturation boosted 1.25× against quantization.
    let acStart = hasAlpha ? 6 : 5
    var acIndex = 0
    func channel(_ nx: Int, _ ny: Int, _ scale: Double) -> [Double] {
      var ac: [Double] = []
      for cy in 0..<ny {
        var cx = cy > 0 ? 0 : 1
        while cx * ny < nx * (ny - cy) {
          let at = acStart + (acIndex >> 1)
          let byte = at < hash.count ? Int(hash[at]) : 0
          ac.append((Double((byte >> ((acIndex & 1) << 2)) & 15) / 7.5 - 1) * scale)
          acIndex += 1
          cx += 1
        }
      }
      return ac
    }
    let lAC = channel(lx, ly, lScale)
    let pAC = channel(3, 3, pScale * 1.25)
    let qAC = channel(3, 3, qScale * 1.25)
    let aAC = hasAlpha ? channel(5, 5, aScale) : []

    let ratio = Double(isLandscape ? longSide : shortSide) / Double(isLandscape ? shortSide : longSide)
    let width = Int((ratio > 1 ? 32 : 32 * ratio).rounded())
    let height = Int((ratio > 1 ? 32 / ratio : 32).rounded())
    guard (1...32).contains(width), (1...32).contains(height) else { return nil }
    var rgba = [UInt8](repeating: 0, count: width * height * 4)
    let nx = max(lx, hasAlpha ? 5 : 3)
    let ny = max(ly, hasAlpha ? 5 : 3)
    func basis(length: Int, frequencies: Int) -> [[Double]] {
      (0..<length).map { coordinate in
        let angle = Double.pi / Double(length) * (Double(coordinate) + 0.5)
        return (0..<frequencies).map { cos(angle * Double($0)) }
      }
    }
    let horizontal = basis(length: width, frequencies: nx)
    let vertical = basis(length: height, frequencies: ny)
    var i = 0
    for y in 0..<height {
      let fy = vertical[y]
      for x in 0..<width {
        let fx = horizontal[x]
        var l = lDC, p = pDC, q = qDC, a = aDC
        var j = 0
        for cy in 0..<ly {
          let fy2 = fy[cy] * 2
          var cx = cy > 0 ? 0 : 1
          while cx * ly < lx * (ly - cy) {
            l += lAC[j] * fx[cx] * fy2
            j += 1
            cx += 1
          }
        }
        j = 0
        for cy in 0..<3 {
          let fy2 = fy[cy] * 2
          var cx = cy > 0 ? 0 : 1
          while cx < 3 - cy {
            let f = fx[cx] * fy2
            p += pAC[j] * f
            q += qAC[j] * f
            j += 1
            cx += 1
          }
        }
        if hasAlpha {
          j = 0
          for cy in 0..<5 {
            let fy2 = fy[cy] * 2
            var cx = cy > 0 ? 0 : 1
            while cx < 5 - cy {
              a += aAC[j] * fx[cx] * fy2
              j += 1
              cx += 1
            }
          }
        }

        let b = l - 2.0 / 3.0 * p
        let r = (3 * l - b + q) / 2
        let g = r - q
        rgba[i] = byte(r)
        rgba[i + 1] = byte(g)
        rgba[i + 2] = byte(b)
        rgba[i + 3] = byte(a)
        i += 4
      }
    }
    return RGBAImage(width: width, height: height, pixels: rgba)
  }

  /// The hash's mean colour, without decoding the image.
  public static func averageColor(base64: String) -> RGB? {
    guard let hash = base64Bytes(base64), hash.count >= 5 else { return nil }
    let header = Int(hash[0]) | Int(hash[1]) << 8 | Int(hash[2]) << 16
    let l = Double(header & 63) / 63
    let p = Double((header >> 6) & 63) / 31.5 - 1
    let q = Double((header >> 12) & 63) / 31.5 - 1
    let b = l - 2.0 / 3.0 * p
    let r = (3 * l - b + q) / 2
    let g = r - q
    return RGB(byte(r), byte(g), byte(b))
  }

  static func aspectRatio(_ hash: [UInt8]) -> Double {
    guard hash.count >= 5 else { return 1 }
    let header = Int(hash[3])
    let hasAlpha = hash[2] & 0x80 != 0
    let isLandscape = hash[4] & 0x80 != 0
    let longSide = hasAlpha ? 5 : 7
    let shortSide = header & 7
    guard (1...longSide).contains(shortSide) else { return 1 }
    let lx = isLandscape ? longSide : shortSide
    let ly = isLandscape ? shortSide : longSide
    return Double(lx) / Double(ly)
  }

  /// Decodes standard or URL-safe base64 with optional padding; nil for anything else.
  private static func base64Bytes(_ base64: String) -> [UInt8]? {
    guard !base64.isEmpty else { return nil }
    var normalized = String()
    normalized.reserveCapacity(base64.utf8.count + 2)
    var padding = 0
    for scalar in base64.unicodeScalars {
      switch scalar {
      case "=":
        padding += 1
      case "-":
        if padding > 0 { return nil }
        normalized.append("+")
      case "_":
        if padding > 0 { return nil }
        normalized.append("/")
      case "A"..."Z", "a"..."z", "0"..."9", "+", "/":
        if padding > 0 { return nil }
        normalized.append(Character(scalar))
      default:
        return nil
      }
    }
    guard padding <= 2 else { return nil }
    let remainder = normalized.utf8.count % 4
    guard remainder != 1 else { return nil }
    if padding > 0 && (normalized.utf8.count + padding) % 4 != 0 { return nil }
    if remainder > 0 {
      normalized.append(String(repeating: "=", count: 4 - remainder))
    }
    guard let data = Data(base64Encoded: normalized) else { return nil }
    return [UInt8](data)
  }

  /// As a `Uint8Array` stores it: clamped, then truncated.
  private static func byte(_ value: Double) -> UInt8 {
    UInt8(max(0, 255 * min(1, value)))
  }
}
