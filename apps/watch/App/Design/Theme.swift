import SwiftUI
import WatchKit

/**
 * Squirmy's tokens on the watch: the phone app's dark palette (`apps/mobile/src/theme.ts`),
 * sizes that scale from the 40 mm screen to the 49 mm one, and the corner radii of rows and
 * cards. Where there is a cover, screens tint from it instead (`ArtworkPalette`); lavender is
 * the brand tint where there is none.
 */
enum Theme {
  static let background = Color.black
  /// Rows and tiles: a violet-tinted dark, a step above the black.
  static let surface = Color(hex: 0x24_21_2B)
  /// A pressed or quieter surface.
  static let surfaceLow = Color(hex: 0x1C_1A_24)
  static let text = Color(hex: 0xF5_F2_FF)
  static let secondary = Color(hex: 0xA9_A2_B4)
  static let quiet = Color(hex: 0x93_8B_9F)
  static let accent = Color(hex: 0xCB_C1_FF)
  /// What sits on a filled lavender control.
  static let onAccent = Color(hex: 0x19_14_2B)
  static let danger = Color(hex: 0xFF_8F_87)
  /// Unplayable (gray) songs and their art.
  static let fadedOpacity = 0.45
  /// The violet of the worm's tile, for brand moments without a cover.
  static let violet = Color(hex: 0x8F_86_E0)

  /// Rows: the watch's own list platters are about this round.
  static let rowRadius: CGFloat = 18
  static let cardRadius: CGFloat = 26
  /// Small covers in rows.
  static let thumbRadius: CGFloat = 6
}

extension Color {
  /// `0xRRGGBB`.
  init(hex: UInt32, opacity: Double = 1) {
    self.init(red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255, opacity: opacity)
  }

  init(_ rgb: RGB, opacity: Double = 1) {
    let unit = rgb.unit
    self.init(red: unit.red, green: unit.green, blue: unit.blue, opacity: opacity)
  }
}

extension RGB {
  /// The colour mixed toward white by `amount` (0–1), in sRGB.
  func lightened(_ amount: Double) -> RGB {
    func mix(_ value: UInt8) -> UInt8 { UInt8(min(255, Double(value) + (255 - Double(value)) * amount).rounded()) }
    return RGB(mix(r), mix(g), mix(b))
  }

  /// The colour mixed toward black by `amount` (0–1).
  func darkened(_ amount: Double) -> RGB {
    func mix(_ value: UInt8) -> UInt8 { UInt8((Double(value) * (1 - amount)).rounded()) }
    return RGB(mix(r), mix(g), mix(b))
  }

  /// Hue, saturation and brightness, 0–1 each.
  var hsb: (hue: Double, saturation: Double, brightness: Double) {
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

  init(hue: Double, saturation: Double, brightness: Double) {
    let h = (hue - hue.rounded(.down)) * 6
    let c = brightness * saturation
    let x = c * (1 - abs(h.truncatingRemainder(dividingBy: 2) - 1))
    let m = brightness - c
    let (r, g, b): (Double, Double, Double) = switch Int(h) {
    case 0: (c, x, 0)
    case 1: (x, c, 0)
    case 2: (0, c, x)
    case 3: (0, x, c)
    case 4: (x, 0, c)
    default: (c, 0, x)
    }
    self.init(UInt8(((r + m) * 255).rounded()), UInt8(((g + m) * 255).rounded()), UInt8(((b + m) * 255).rounded()))
  }
}

/// The screen's size class, for the few layouts that change between 40 mm and 49 mm.
enum ScreenSize {
  /// The width of this watch's screen in points (162 on 40 mm, 205 on 49 mm).
  @MainActor static var width: CGFloat { WKInterfaceDevice.current().screenBounds.width }
  @MainActor static var height: CGFloat { WKInterfaceDevice.current().screenBounds.height }
  /// 40 mm and 41 mm: the smallest screens, where every point counts.
  @MainActor static var isCompact: Bool { width < 180 }
}
