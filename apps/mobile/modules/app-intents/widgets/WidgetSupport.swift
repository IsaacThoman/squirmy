import ImageIO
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
  /// A cover, decoded no larger than `pixels` across: a widget's memory is small.
  static func image(_ name: String?, pixels: Int = 540) -> UIImage? {
    guard let url = name.flatMap(SurfacePaths.artwork(named:)),
          let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
          ] as CFDictionary) else { return nil }
    return UIImage(cgImage: image)
  }
}

extension Color {
  /// The accent on a dark surface, as the app's own dark appearance has it.
  static let squirmyLavender = Color(red: 157.0 / 255, green: 140.0 / 255, blue: 224.0 / 255)
  /// Liked Songs' flat purple (client-core's `likedCoverTone`).
  static let squirmyLiked = Color(red: 120.0 / 255, green: 98.0 / 255, blue: 180.0 / 255)
  /// A made cover's field with no art to take a color from (client-core's `blankTone`).
  static let squirmyBlank = Color(red: 46.0 / 255, green: 44.0 / 255, blue: 51.0 / 255)
  /// The app icon's background, and text that reads on it.
  static let wormField = Color(red: 157.0 / 255, green: 153.0 / 255, blue: 214.0 / 255)
  static let wormInk = Color(red: 38.0 / 255, green: 28.0 / 255, blue: 76.0 / 255)

  /// Behind a grid of covers and the downloads: the icon's purple at its quietest, pale in Light and near black in Dark.
  static let squirmySurface = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 26.0 / 255, green: 20.0 / 255, blue: 46.0 / 255, alpha: 1)
      : UIColor(red: 243.0 / 255, green: 241.0 / 255, blue: 252.0 / 255, alpha: 1)
  })

  /// From the server's `#rrggbb`.
  init?(hex: String?) {
    guard let hex, hex.hasPrefix("#"), hex.count == 7, let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
    self.init(
      red: Double((value >> 16) & 0xFF) / 255,
      green: Double((value >> 8) & 0xFF) / 255,
      blue: Double(value & 0xFF) / 255
    )
  }
}

/**
 * The stage behind a widget: a cover's colors blurred past recognition, twice as saturated and
 * held dark enough for white text, as the app draws Now Playing and its album pages (client-core's
 * `backdrop.ts`, its vibrant band). Dark in both appearances, as Now Playing is.
 */
enum Backdrop {
  /// White text keeps 7:1 or more over this relative luminance.
  private static let band = 0.085
  private static let side = 48

  static func image(from cover: UIImage?) -> UIImage? {
    guard let cover = cover?.cgImage, let context = canvas(side: side) else { return nil }
    context.draw(cover, in: CGRect(x: 0, y: 0, width: side, height: side))
    guard let data = context.data?.bindMemory(to: UInt8.self, capacity: context.bytesPerRow * side) else { return nil }
    let row = context.bytesPerRow
    for channel in 0..<3 {
      var plane = (0..<side * side).map { Double(data[$0 / side * row + $0 % side * 4 + channel]) / 255 }
      // Three box blurs each way are a Gaussian.
      for _ in 0..<3 { plane = blurredRowsTransposed(blurredRowsTransposed(plane)) }
      for at in plane.indices { data[at / side * row + at % side * 4 + channel] = UInt8(plane[at] * 255) }
    }
    for y in 0..<side {
      for x in 0..<side {
        let at = y * row + x * 4
        let held = hold(Double(data[at]) / 255, Double(data[at + 1]) / 255, Double(data[at + 2]) / 255)
        data[at] = UInt8(held.0 * 255)
        data[at + 1] = UInt8(held.1 * 255)
        data[at + 2] = UInt8(held.2 * 255)
      }
    }
    return context.makeImage().map { UIImage(cgImage: $0) }
  }

  /// A box blur along each row, its edge colors repeated, returned with rows and columns swapped.
  private static func blurredRowsTransposed(_ plane: [Double]) -> [Double] {
    let radius = side / 6
    var out = plane
    for y in 0..<side {
      for x in 0..<side {
        var sum = 0.0
        for step in -radius...radius { sum += plane[y * side + min(side - 1, max(0, x + step))] }
        out[x * side + y] = sum / Double(radius * 2 + 1)
      }
    }
    return out
  }

  private static func canvas(side: Int) -> CGContext? {
    let context = CGContext(
      data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )
    context?.interpolationQuality = .high
    return context
  }

  private static func hold(_ r: Double, _ g: Double, _ b: Double) -> (Double, Double, Double) {
    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    let saturated = [r, g, b].map { linear(min(1, max(0, luma + 2 * ($0 - luma)))) }
    let luminance = 0.2126 * saturated[0] + 0.7152 * saturated[1] + 0.0722 * saturated[2]
    let scale = luminance > band ? band / luminance : 1
    return (encoded(saturated[0] * scale), encoded(saturated[1] * scale), encoded(saturated[2] * scale))
  }

  private static func linear(_ value: Double) -> Double {
    value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
  }

  private static func encoded(_ value: Double) -> Double {
    value <= 0.0031308 ? value * 12.92 : 1.055 * pow(value, 1 / 2.4) - 0.055
  }
}

/// `Backdrop` filling its space, or the deep neutral where there is no cover.
struct BackdropView: View {
  let image: UIImage?

  var body: some View {
    Color.squirmyBlank.overlay {
      if let image {
        Image(uiImage: image).resizable().interpolation(.high)
      }
    }
  }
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

/// Squirmy's icon, for full color only: toned to one color its eyes go hollow, so views leave it out there. A Live Activity draws a gray
/// box for any image larger than its space, so the small sizes have pictures of their own.
struct WormMark: View {
  /// Nil fills the space there is, as a cover does.
  var size: CGFloat?

  var body: some View {
    ZStack {
      if let size, size <= 44 {
        Image(size <= 24 ? "WormIconSmall" : "WormIcon").resizable()
      } else {
        Color.wormField
        Image("Worm").resizable().scaledToFit()
      }
    }
    .aspectRatio(1, contentMode: .fit)
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// Squirmy for the round Lock Screen widget, rendered in gray so its eyes survive losing their color.
struct WormBadge: View {
  var body: some View {
    Image("WormBadge")
      .resizable()
      .scaledToFit()
      .background(Color.primary.opacity(0.14))
      .clipShape(Circle())
  }
}

/// A widget with nothing to show yet: Squirmy across all of it, coming in from the leading edge, and a line of text.
struct WormScene: View {
  let title: String
  var message: String?
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var rendering
  @Environment(\.showsWidgetContainerBackground) private var showsBackground

  private var pictured: Bool { rendering == .fullColor && showsBackground }

  var body: some View {
    GeometryReader { proxy in
      if pictured {
        // The head sits at 0.32...0.72 of the picture both ways; the text keeps clear of it.
        let wide = family == .systemMedium
        let side = wide ? proxy.size.height * 1.5 : proxy.size.width * 1.12
        ZStack(alignment: .topLeading) {
          Image("Worm")
            .resizable()
            .frame(width: side, height: side)
            .offset(y: wide ? -side * 0.2 : proxy.size.height - side * 0.84)
            .accessibilityHidden(true)
          text
            .foregroundStyle(Color.wormInk)
            .padding(.leading, wide ? side * 0.78 : 16)
            .padding([.vertical, .trailing], 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: wide ? .leading : .topLeading)
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
      } else {
        text
          .padding(16)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.large)
    .widgetBackground { Color.wormField }
  }

  private var text: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(title).font(.headline)
      if let message, family != .systemSmall {
        Text(message).font(.subheadline).opacity(0.85)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine)
  }
}

/**
 * One picture, square and cropped to fill. Anchored to a layout-neutral 1:1 `Color.clear` with the
 * image in `.overlay`, so a cover that is not square can never push its neighbors around.
 */
struct SquareImage: View {
  let image: UIImage

  var body: some View {
    Color.clear
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        Image(uiImage: image)
          .resizable()
          .coverRendering()
          .scaledToFill()
      }
      .clipped()
  }
}

/// The song's cover, or Squirmy for one without.
struct SongCover: View {
  let image: UIImage?
  @Environment(\.widgetRenderingMode) private var rendering

  var body: some View {
    if let image {
      SquareImage(image: image)
    } else if rendering == .fullColor {
      WormMark()
    } else {
      Color.primary.opacity(0.16)
        .aspectRatio(1, contentMode: .fit)
        .overlay { Image(systemName: "music.note").font(.title.weight(.semibold)) }
        .accessibilityHidden(true)
    }
  }
}

/**
 * A tile's cover as the app draws it (client-core's `cover-art.ts`): an album's art, an artist in a
 * circle, a playlist's first four covers as a mosaic, Liked Songs' heart on its purple, and a list
 * nobody drew a cover for, a mix above all, as its name on one color over a row of its covers.
 * Clipped with concrete shapes (never `AnyShape`) so WidgetKit `Link` hit-testing covers the artwork.
 */
struct ItemCover: View {
  let item: SurfaceItem
  let size: CGFloat
  @Environment(\.widgetRenderingMode) private var rendering

  var body: some View {
    if item.kind == "artist" {
      picture.frame(width: size, height: size).clipShape(Circle()).contentShape(Circle())
    } else {
      let shape = RoundedRectangle(cornerRadius: size * 0.09, style: .continuous)
      picture.frame(width: size, height: size).clipShape(shape).contentShape(shape)
    }
  }

  @ViewBuilder
  private var picture: some View {
    let covers = item.covers ?? []
    if item.kind == "liked" {
      symbol("heart.fill", on: .squirmyLiked)
    } else if item.kind == "mix" {
      made(covers)
    } else if item.kind == "playlist", covers.count >= 4 {
      mosaic(covers)
    } else if let image = WidgetArtwork.image(item.artwork, pixels: Int(size * 3)) {
      SquareImage(image: image)
    } else if item.kind == "artist" {
      symbol("person.fill", on: .squirmyBlank)
    } else {
      made(covers)
    }
  }

  /// Opaque fills turn into flat blocks where iOS tints widgets, so a field is only a hint there.
  private func field(_ color: Color) -> some View {
    rendering == .fullColor ? color : Color.primary.opacity(0.16)
  }

  private func symbol(_ name: String, on color: Color) -> some View {
    ZStack {
      field(color)
      Image(systemName: name)
        .font(.system(size: max(18, size * 0.28), weight: .semibold))
        .foregroundStyle(.white)
        .widgetAccentable()
    }
  }

  private func mosaic(_ covers: [String]) -> some View {
    let cell = size / 2
    return VStack(spacing: 0) {
      ForEach(0..<2, id: \.self) { row in
        HStack(spacing: 0) {
          ForEach(0..<2, id: \.self) { column in
            thumbnail(covers[row * 2 + column], side: cell)
          }
        }
      }
    }
  }

  /// `madeCoverLayout`'s proportions.
  private func made(_ covers: [String]) -> some View {
    let inset = size * 0.085
    let gap = size * 0.03
    let side = (size - inset * 2 - gap * 2) / 3
    return ZStack(alignment: .topLeading) {
      field(Color(hex: item.tone) ?? .squirmyBlank)
      VStack(alignment: .leading, spacing: 0) {
        Text(item.title)
          .font(.system(size: size * 0.135, weight: .bold))
          .foregroundStyle(.white)
          .lineLimit(covers.isEmpty ? 4 : 3)
          .minimumScaleFactor(0.8)
        Spacer(minLength: 0)
        HStack(spacing: gap) {
          ForEach(covers.prefix(3), id: \.self) { name in
            thumbnail(name, side: side)
              .clipShape(RoundedRectangle(cornerRadius: max(2, size * 0.025), style: .continuous))
          }
        }
      }
      .padding(EdgeInsets(top: size * 0.08, leading: inset, bottom: inset, trailing: inset))
    }
  }

  @ViewBuilder
  private func thumbnail(_ name: String, side: CGFloat) -> some View {
    Group {
      if let image = WidgetArtwork.image(name, pixels: Int(side * 3)) {
        SquareImage(image: image)
      } else {
        Color.white.opacity(0.12)
      }
    }
    .frame(width: side, height: side)
  }
}
