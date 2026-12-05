import SwiftUI
import UIKit
import WatchKit

/**
 * The colours a cover lends the page drawn over it: the backdrop's mesh (SquirmyKit's
 * `Backdrop`, from the ThumbHash), a tint for the artist line and small labels, and a tint
 * for glass buttons. Covers without a ThumbHash use their colour; no cover uses Squirmy's
 * violet. Made once per cover and kept.
 */
struct ArtworkPalette: Equatable {
  /// `3 × 3`, row-major, for `MeshGradient`.
  var mesh: [Color]
  var average: Color
  /// The artist line and other tinted text: the cover's most colourful hue, light.
  var tint: Color
  /// Glass controls drawn over the backdrop.
  var glass: Color
  /// A light cover's backdrop: glyphs on filled controls go dark.
  var isLight: Bool

  /// Squirmy's own, for no cover.
  static let brand = ArtworkPalette.make(Backdrop.gradient([RGB(0x3B, 0x2E, 0x7A), RGB(0x8F, 0x86, 0xE0)]))

  /// Nothing to show (Not Playing): a quiet neutral.
  static let neutral = ArtworkPalette.make(Backdrop.solid(RGB(0x1C, 0x1A, 0x24)), tint: RGB(0xA9, 0xA2, 0xB4))

  @MainActor private static var cache: [String: ArtworkPalette] = [:]

  @MainActor static func of(_ artwork: Artwork?) -> ArtworkPalette {
    guard let artwork else { return .brand }
    let key = artwork.id + (artwork.thumbhash ?? artwork.color ?? "")
    if let kept = cache[key] { return kept }
    let made = make(Backdrop.of(artwork, appearance: .dark, rows: 3, columns: 3))
    if cache.count > 200 { cache.removeAll() }
    cache[key] = made
    return made
  }

  private static func make(_ backdrop: Backdrop, tint fixed: RGB? = nil) -> ArtworkPalette {
    // The backdrop is kept dark enough for white text; lift it a little toward the cover's own
    // brightness so a page reads as the cover's colour, as Apple's players do, not as black.
    let mesh = backdrop.mesh.map { lift($0) }
    let colourful = backdrop.mesh.max { $0.hsb.saturation * $0.hsb.brightness < $1.hsb.saturation * $1.hsb.brightness } ?? backdrop.average
    let hsb = colourful.hsb
    let tint = fixed ?? (hsb.saturation < 0.12
      ? RGB(hue: hsb.hue, saturation: hsb.saturation, brightness: 0.86)
      : RGB(hue: hsb.hue, saturation: min(0.5, max(0.32, hsb.saturation)), brightness: 1))
    let average = lift(backdrop.average)
    return ArtworkPalette(
      mesh: mesh.map { Color($0) }, average: Color(average), tint: Color(tint), glass: Color(average.lightened(0.18)),
      isLight: average.luminance > 0.35
    )
  }

  /// Toward a brighter, more saturated version of the same hue, staying under white text's contrast floor.
  private static func lift(_ color: RGB) -> RGB {
    let hsb = color.hsb
    let saturation = hsb.saturation < 0.08 ? hsb.saturation : min(1, hsb.saturation * 1.35 + 0.04)
    return RGB(hue: hsb.hue, saturation: saturation, brightness: min(0.62, hsb.brightness * 1.28 + 0.03))
  }
}

/// Decoded covers this session, keyed by cover and size, so a row scrolled back into view draws at once.
@MainActor
private enum CoverMemory {
  static let images = NSCache<NSString, UIImage>()
  static let placeholders = NSCache<NSString, UIImage>()

  static func placeholder(_ hash: String) -> UIImage? {
    if let image = placeholders.object(forKey: hash as NSString) { return image }
    guard let decoded = ThumbHash.decode(base64: hash), let image = decoded.uiImage else { return nil }
    placeholders.setObject(image, forKey: hash as NSString)
    return image
  }
}

extension RGBAImage {
  /// The pixels as an image, opaque.
  var uiImage: UIImage? {
    var bytes = pixels
    for at in stride(from: 3, to: bytes.count, by: 4) { bytes[at] = 255 }
    guard let provider = CGDataProvider(data: Data(bytes) as CFData),
          let image = CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
          )
    else { return nil }
    return UIImage(cgImage: image)
  }
}

/**
 * A cover: the image at the size it is drawn, from `app.artwork`; until it arrives, its
 * ThumbHash (a blur of it), else its colour, else a gray tile with a note, as Apple's are.
 * Give it a frame; it fills it. `points` is the width it is drawn at, for the size fetched.
 */
struct CoverView: View {
  @Environment(AppModel.self) private var app
  let artwork: Artwork?
  var points: CGFloat
  var cornerRadius: CGFloat = 8
  var circle = false
  /// The glyph of the empty tile.
  var symbol = "music.note"
  /// Gray (unplayable).
  var faded = false

  @State private var loaded: UIImage?
  @State private var loadedKey: String?

  private struct TaskKey: Equatable {
    var cover: String?
    var offline: Bool
  }

  private var key: String? {
    guard let artwork else { return nil }
    return "\(artwork.id)-\(Int(points * WKInterfaceDevice.current().screenScale))"
  }

  var body: some View {
    let image = (loadedKey == key ? loaded : nil) ?? key.flatMap { CoverMemory.images.object(forKey: $0 as NSString) }
    ZStack {
      placeholder
      if let image {
        Image(uiImage: image).resizable().scaledToFill().transition(.opacity)
      }
    }
    .aspectRatio(1, contentMode: .fit)
    .clipShape(shape)
    .opacity(faded ? Theme.fadedOpacity : 1)
    .saturation(faded ? 0 : 1)
    // Again when the connection comes back: a cover that failed offline loads by itself.
    .task(id: TaskKey(cover: key, offline: app.isOffline)) {
      guard let key, loadedKey != key || loaded == nil else { return }
      // Another row with the same cover may have loaded it after this one was drawn: show it.
      if let kept = CoverMemory.images.object(forKey: key as NSString) {
        if loadedKey != key { loaded = kept; loadedKey = key }
        return
      }
      // A request can fail while the server is busy or the watch changes network: try a few
      // times rather than leave the blur up until the row is scrolled away and back.
      for wait in [1.5, 4.0, 10.0] {
        if let fetched = await fetch() {
          CoverMemory.images.setObject(fetched, forKey: key as NSString)
          loadedKey = key
          withAnimation(.easeOut(duration: 0.2)) { loaded = fetched }
          return
        }
        if app.isOffline { return }
        try? await Task.sleep(for: .seconds(wait))
        if Task.isCancelled { return }
      }
    }
    .accessibilityHidden(true)
  }

  /// The cover at the size drawn; failing that (offline), the nearest size a download keeps.
  private func fetch() async -> UIImage? {
    if let image = await app.artwork(artwork, points: points) { return image }
    let scale = WKInterfaceDevice.current().screenScale
    let asked = points * scale
    let kept: [CGFloat] = [160, 300]
    for pixels in kept.filter({ $0 > asked }) + kept.filter({ $0 <= asked }).reversed() {
      if Task.isCancelled { return nil }
      if let image = await app.artwork(artwork, points: pixels / scale) { return image }
    }
    return nil
  }

  private var shape: AnyShape {
    circle ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
  }

  @ViewBuilder private var placeholder: some View {
    if let hash = artwork?.thumbhash, let blur = CoverMemory.placeholder(hash) {
      Image(uiImage: blur).resizable().scaledToFill()
    } else if let color = artwork?.color.flatMap(RGB.init(hex:)) {
      Color(color)
    } else {
      EmptyCoverTile(symbol: symbol)
    }
  }
}

/// The gray tile with a glyph that stands for a cover there is none of (Apple's "Not Playing" note).
struct EmptyCoverTile: View {
  var symbol = "music.note"

  var body: some View {
    GeometryReader { proxy in
      ZStack {
        LinearGradient(colors: [Color(hex: 0x5C_59_63), Color(hex: 0x48_45_4F)], startPoint: .top, endPoint: .bottom)
        Image(systemName: symbol)
          .font(.system(size: proxy.size.width * 0.42, weight: .medium))
          .foregroundStyle(.white.opacity(0.55))
      }
    }
  }
}

/**
 * The full-bleed colour behind a page about a cover: a 3 × 3 `MeshGradient` of its palette.
 * While `animated`, its inner points drift slowly (not with Reduce Motion, nor in Always On).
 */
struct ArtworkBackdrop: View {
  var palette: ArtworkPalette
  var animated = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    let moving = animated && !reduceMotion && !dimmed
    TimelineView(.animation(minimumInterval: 1 / 20, paused: !moving)) { context in
      let t = moving ? context.date.timeIntervalSinceReferenceDate : 0
      MeshGradient(width: 3, height: 3, points: Self.points(at: t), colors: palette.mesh, smoothsColors: true)
    }
    .overlay {
      // Darker at the top and bottom, where the clock and the controls sit.
      LinearGradient(stops: [.init(color: .black.opacity(0.28), location: 0), .init(color: .clear, location: 0.3), .init(color: .clear, location: 0.7), .init(color: .black.opacity(0.22), location: 1)], startPoint: .top, endPoint: .bottom)
    }
    .opacity(dimmed ? 0.55 : 1)
    .animation(.easeInOut(duration: 0.8), value: palette)
    .ignoresSafeArea()
    .accessibilityHidden(true)
  }

  /// The mesh's points: corners fixed, the edges and centre swaying a few percent.
  static func points(at t: Double) -> [SIMD2<Float>] {
    func wave(_ speed: Double, _ phase: Double, _ amount: Double) -> Float { Float(sin(t * speed + phase) * amount) }
    return [
      [0, 0], [0.5 + wave(0.21, 0, 0.12), 0], [1, 0],
      [0, 0.5 + wave(0.17, 1.3, 0.1)], [0.5 + wave(0.13, 2.1, 0.14), 0.5 + wave(0.19, 0.4, 0.12)], [1, 0.5 + wave(0.23, 3.4, 0.1)],
      [0, 1], [0.5 + wave(0.15, 4.2, 0.12), 1], [1, 1],
    ]
  }
}
