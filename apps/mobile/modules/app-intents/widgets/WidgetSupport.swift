import SwiftUI
import UIKit
import WidgetKit

/// Links into the app, under the scheme of the build the extension came with (`squirmy`, or `squirmy-dev`).
enum WidgetLinks {
  private static var scheme: String {
    let raw = (Bundle.main.object(forInfoDictionaryKey: "SquirmyURLScheme") as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if let raw, !raw.isEmpty, raw != "undefined" { return raw }
    return "squirmy"
  }

  static var home: URL {
    URL(string: "\(scheme)://") ?? URL(string: "squirmy://")!
  }

  static func url(_ path: String) -> URL? {
    let trimmed = path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !trimmed.isEmpty else { return home }
    if let direct = URL(string: "\(scheme)://\(trimmed)") {
      return direct
    }
    let encoded = trimmed
      .split(separator: "/", omittingEmptySubsequences: false)
      .map { segment in
        String(segment).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? String(segment)
      }
      .joined(separator: "/")
    return URL(string: "\(scheme)://\(encoded)")
  }

  static var nowPlaying: URL? { url("now-playing") }
  static var downloads: URL? { url("downloads") }
}

enum WidgetArtwork {
  static func image(_ name: String?) -> UIImage? {
    guard let url = name.flatMap(SurfacePaths.artwork(named:)) else { return nil }
    return UIImage(contentsOfFile: url.path)
  }
}

extension Color {
  /// Squirmy's brand purple, adapting for Light and Dark Mode even without an asset catalog tint.
  static let squirmyAccent = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 157.0 / 255, green: 140.0 / 255, blue: 224.0 / 255, alpha: 1)
      : UIColor(red: 120.0 / 255, green: 98.0 / 255, blue: 180.0 / 255, alpha: 1)
  })

  /// From the server's `#rrggbb`.
  init?(hex: String?) {
    guard let rgb = parseHexRGB(hex) else { return nil }
    self.init(red: rgb.r, green: rgb.g, blue: rgb.b)
  }
}

private func parseHexRGB(_ hex: String?) -> (r: Double, g: Double, b: Double)? {
  guard let hex, hex.hasPrefix("#"), hex.count == 7, let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
  return (
    Double((value >> 16) & 0xFF) / 255,
    Double((value >> 8) & 0xFF) / 255,
    Double(value & 0xFF) / 255
  )
}

private func relativeLuminance(r: Double, g: Double, b: Double) -> Double {
  let linear = { (c: Double) -> Double in
    c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/// How dark the scrim over a cover's dominant color should be for the current appearance.
func backgroundOverlayOpacity(forHex hex: String?, scheme: ColorScheme) -> Double {
  guard scheme == .dark else { return 0.12 }
  guard let rgb = parseHexRGB(hex) else { return 0.45 }
  let raw = relativeLuminance(r: rgb.r, g: rgb.g, b: rgb.b)
  // Very bright covers (pastels, white) need a deeper scrim in Dark Mode so white text stays crisp.
  return raw > 0.55 ? 0.62 : 0.45
}

/// Picks black or white foreground text based on the actual post-overlay WCAG luminance.
func preferredForeground(forHex hex: String?, scheme: ColorScheme) -> Color? {
  guard let rgb = parseHexRGB(hex) else { return nil }
  let overlay = backgroundOverlayOpacity(forHex: hex, scheme: scheme)
  let factor = 1.0 - overlay
  let effective = relativeLuminance(r: rgb.r * factor, g: rgb.g * factor, b: rgb.b * factor)
  // WCAG geometric midpoint (~0.179) guarantees >= 4.5:1 contrast with either black or white.
  return effective > 0.179 ? .black : .white
}

extension View {
  /// The widget's background, which iOS takes away in tinted modes and StandBy.
  func widgetBackground<Background: View>(@ViewBuilder _ background: () -> Background) -> some View {
    containerBackground(for: .widget, content: background)
  }
}

extension Image {
  /// A cover in a tinted Home Screen keeps its picture, toned to the tint, rather than turning into a flat shape.
  @ViewBuilder
  func coverRendering() -> some View {
    if #available(iOS 18.0, *) {
      widgetAccentedRenderingMode(.accentedDesaturated)
    } else {
      self
    }
  }
}

/// A cover, Liked Songs' heart on its flat purple, or a gradient with a symbol for anything else with none.
///
/// Anchored to a layout-neutral 1:1 `Color.clear` with the image drawn in `.overlay` so non-square
/// or high-resolution covers can never expand their parent `Grid`/`HStack` or shift siblings, and
/// clipped with concrete shapes (never `AnyShape`) so WidgetKit `Link` hit-testing covers the artwork.
struct CoverView: View {
  let image: UIImage?
  let color: String?
  let symbol: String
  var round = false
  var radius: CGFloat = 8
  var symbolSize: CGFloat = 20
  @Environment(\.widgetRenderingMode) private var rendering

  var body: some View {
    let square = Color.clear
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        if let image {
          Image(uiImage: image)
            .resizable()
            .coverRendering()
            .scaledToFill()
        } else if rendering != .fullColor {
          // On iOS 18+ tinted Home Screens, opaque fills collapse into flat monochrome blocks.
          ZStack {
            Color.primary.opacity(0.14)
            Image(systemName: symbol)
              .font(.system(size: symbolSize, weight: .semibold))
              .foregroundStyle(.primary)
              .widgetAccentable()
          }
        } else if symbol == "heart.fill" {
          // Liked Songs: its heart in white on one flat purple, its cover in the app and everywhere else.
          ZStack {
            Color(red: 120.0 / 255, green: 98.0 / 255, blue: 180.0 / 255)
            Image(systemName: symbol)
              .font(.system(size: symbolSize, weight: .semibold))
              .foregroundStyle(.white)
          }
        } else {
          ZStack {
            LinearGradient(
              colors: [Color(hex: color) ?? Color(red: 0.62, green: 0.6, blue: 0.84), Color(red: 0.19, green: 0.15, blue: 0.29)],
              startPoint: .topLeading, endPoint: .bottomTrailing
            )
            Image(systemName: symbol)
              .font(.system(size: symbolSize, weight: .semibold))
              .foregroundStyle(.white.opacity(0.9))
          }
        }
      }
      .clipped()

    if round {
      square
        .clipShape(Circle())
        .contentShape(Circle())
    } else {
      square
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
  }
}

func symbol(forKind kind: String) -> String {
  switch kind {
  case "liked": return "heart.fill"
  case "artist": return "person.fill"
  case "playlist", "mix": return "music.note.list"
  default: return "music.note"
  }
}
