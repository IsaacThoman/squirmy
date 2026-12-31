import Foundation

/**
 * The colours the watch draws around a cover: Now Playing, the "…" menu and the detail pages.
 *
 * The phone's backdrop (`backdropPixel`) is held dark enough for any text. The watch lifts it
 * toward the cover's own colour, as Apple's players do, but only so far: the mesh is muted
 * (saturation and brightness capped, so a vivid cover does not turn the screen into a neon
 * wash that competes with it) and no colour of it may be bright enough to take white text
 * under 7:1. Every text colour is then measured, not eyeballed, against the brightest colour
 * of the mesh (the overlays drawn on top only darken):
 *
 * - `tint`, the artist line and other small coloured text, at least 4.5:1;
 * - `secondaryOpacity`, the opacity white secondary text needs for 4.5:1.
 */
public struct CoverPalette: Sendable, Equatable {
  /// Row-major, for `MeshGradient`.
  public var mesh: [RGB]
  public var average: RGB
  /// The cover's most colourful hue, light enough to read.
  public var tint: RGB
  /// Glass and filled controls drawn over the backdrop: a little lighter than its average.
  public var glass: RGB
  /// White at this opacity reads at 4.5:1 over every colour of the mesh.
  public var secondaryOpacity: Double
  /// The brightest colour of the mesh: what every contrast here is measured against.
  public var brightest: RGB

  /// White text (titles) over the mesh.
  public static let titleContrast = 7.0
  /// Small coloured and secondary text over the mesh (WCAG AA).
  public static let textContrast = 4.5
  /// The brightest a colour of the mesh may be: white over it is then at least 7:1.
  public static let maxLuminance = 1.05 / titleContrast - 0.05

  public init(_ backdrop: Backdrop, tint fixed: RGB? = nil) {
    let lifted = backdrop.mesh.map(Self.lift)
    mesh = lifted
    average = Self.lift(backdrop.average)
    brightest = lifted.max { $0.luminance < $1.luminance } ?? average
    let colourful = backdrop.mesh.max { $0.hsb.saturation * $0.hsb.brightness < $1.hsb.saturation * $1.hsb.brightness } ?? backdrop.average
    tint = Self.readable(fixed ?? Self.tint(of: colourful), over: brightest)
    glass = average.lightened(0.18)
    secondaryOpacity = Self.opacity(of: RGB(255, 255, 255), over: brightest, reaching: Self.textContrast, from: 0.6)
  }

  /// Toward the cover's colour: a little brighter and more saturated than the phone's band, muted, and never too bright for white.
  public static func lift(_ color: RGB) -> RGB {
    let hsb = color.hsb
    let saturation = hsb.saturation < 0.08 ? hsb.saturation : min(0.68, hsb.saturation * 1.1 + 0.03)
    let lifted = RGB(hue: hsb.hue, saturation: saturation, brightness: min(0.5, hsb.brightness * 1.18 + 0.03))
    // A little under the line: rounding to bytes can lift it a hair.
    return lifted.held(below: maxLuminance - 0.003)
  }

  /// The tint a cover's most colourful colour suggests: its hue, light; a gray cover's stays gray.
  static func tint(of colourful: RGB) -> RGB {
    let hsb = colourful.hsb
    if hsb.saturation < 0.12 { return RGB(hue: hsb.hue, saturation: hsb.saturation, brightness: 0.86) }
    return RGB(hue: hsb.hue, saturation: min(0.5, max(0.32, hsb.saturation)), brightness: 1)
  }

  /// `color`, washed toward white until it reads at 4.5:1 over `under`.
  public static func readable(_ color: RGB, over under: RGB, contrast: Double = textContrast) -> RGB {
    var candidate = color
    var step = 0.0
    while contrastRatio(candidate, under) < contrast, step < 1 {
      step = min(1, step + 0.04)
      candidate = color.lightened(step)
    }
    return candidate
  }

  /// The least opacity of `color` (from `from`, in steps of 0.02) that reads at `contrast` over `under`.
  public static func opacity(of color: RGB, over under: RGB, reaching contrast: Double, from: Double) -> Double {
    var alpha = from.isFinite ? min(1, max(0, from)) : 0
    while alpha < 1, contrastRatio(composite(color, alpha: alpha, over: under), under) < contrast { alpha = min(1, alpha + 0.02) }
    return alpha
  }
}

extension RGB {
  /// The colour mixed toward white by `amount` (0–1), in sRGB.
  public func lightened(_ amount: Double) -> RGB {
    let t = amount.isFinite ? min(1, max(0, amount)) : 0
    func mix(_ value: UInt8) -> UInt8 { UInt8(min(255, max(0, Double(value) + (255 - Double(value)) * t)).rounded()) }
    return RGB(mix(r), mix(g), mix(b))
  }

  /// The colour mixed toward black by `amount` (0–1).
  public func darkened(_ amount: Double) -> RGB {
    let t = amount.isFinite ? min(1, max(0, amount)) : 0
    func mix(_ value: UInt8) -> UInt8 { UInt8(min(255, max(0, Double(value) * (1 - t))).rounded()) }
    return RGB(mix(r), mix(g), mix(b))
  }

  /// The same hue no brighter than `luminance`: scaled down in linear light.
  public func held(below luminance: Double) -> RGB {
    let current = self.luminance
    guard current > luminance, current > 0 else { return self }
    let scale = luminance / current
    return RGB(toByte(toLinear(Double(r)) * scale), toByte(toLinear(Double(g)) * scale), toByte(toLinear(Double(b)) * scale))
  }

  /// Hue, saturation and brightness, 0–1 each.
  public var hsb: (hue: Double, saturation: Double, brightness: Double) {
    let (red, green, blue) = unit
    let high = max(red, green, blue)
    let low = min(red, green, blue)
    let delta = high - low
    var hue = 0.0
    if delta > 0 {
      if high == red { hue = ((green - blue) / delta).truncatingRemainder(dividingBy: 6) }
      else if high == green { hue = (blue - red) / delta + 2 }
      else { hue = (red - green) / delta + 4 }
      hue /= 6
      if hue < 0 { hue += 1 }
    }
    return (hue, high == 0 ? 0 : delta / high, high)
  }

  public init(hue: Double, saturation: Double, brightness: Double) {
    let validHue = hue.isFinite ? hue : 0
    let s = saturation.isFinite ? min(1, max(0, saturation)) : 0
    let v = brightness.isFinite ? min(1, max(0, brightness)) : 0
    let h = (validHue - validHue.rounded(.down)) * 6
    let c = v * s
    let x = c * (1 - abs(h.truncatingRemainder(dividingBy: 2) - 1))
    let m = v - c
    let (r, g, b): (Double, Double, Double) = switch Int(h) {
    case 0: (c, x, 0)
    case 1: (x, c, 0)
    case 2: (0, c, x)
    case 3: (0, x, c)
    case 4: (x, 0, c)
    default: (c, 0, x)
    }
    func byte(_ channel: Double) -> UInt8 { UInt8(min(255, max(0, (channel * 255).rounded()))) }
    self.init(byte(r + m), byte(g + m), byte(b + m))
  }
}
