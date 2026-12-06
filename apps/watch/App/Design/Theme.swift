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

/// The screen's size class, for the few layouts that change between 40 mm and 49 mm.
enum ScreenSize {
  /// The width of this watch's screen in points (162 on 40 mm, 205 on 49 mm).
  @MainActor static var width: CGFloat { WKInterfaceDevice.current().screenBounds.width }
  @MainActor static var height: CGFloat { WKInterfaceDevice.current().screenBounds.height }
  /// 40 mm and 41 mm: the smallest screens, where every point counts.
  @MainActor static var isCompact: Bool { width < 180 }
}
