import Observation
import SwiftUI
import UIKit
import WatchKit

/// Transient per-key signal so only views waiting on this uncached ThumbHash re-evaluate when it lands.
@MainActor @Observable
private final class PendingPalette {
  var ready = false
}

/**
 * The colours a cover lends the page drawn over it: the backdrop's mesh (SquirmyKit's
 * `CoverPalette`, from the ThumbHash: muted, never too bright for white), a tint for the
 * artist line and small labels and an opacity for white secondary text, both measured to read
 * at 4.5:1 over the brightest part of the backdrop, and a tint for glass buttons. Covers
 * without a ThumbHash use their colour; no cover uses Squirmy's violet. Made once per cover and kept.
 */
struct ArtworkPalette: Equatable, Sendable {
  /// `3 × 3`, row-major, for `MeshGradient`.
  var mesh: [Color]
  var average: Color
  /// The artist line and other tinted text: the cover's most colourful hue, light enough to read.
  var tint: Color
  /// Glass controls drawn over the backdrop.
  var glass: Color
  /// Secondary white text (a menu row's detail, a queue row's artist): readable over this backdrop.
  var secondary: Color
  /// A light cover's backdrop: glyphs on filled controls go dark.
  var isLight: Bool

  /// Squirmy's own, for no cover.
  static let brand = ArtworkPalette.make(Backdrop.gradient([RGB(0x3B, 0x2E, 0x7A), RGB(0x8F, 0x86, 0xE0)]))

  /// Nothing to show (Not Playing): a quiet neutral.
  static let neutral = ArtworkPalette.make(Backdrop.solid(RGB(0x1C, 0x1A, 0x24)), tint: RGB(0xA9, 0xA2, 0xB4))

  private final class Entry {
    let palette: ArtworkPalette
    init(_ palette: ArtworkPalette) { self.palette = palette }
  }

  @MainActor private static let cache: NSCache<NSString, Entry> = {
    let cache = NSCache<NSString, Entry>()
    cache.countLimit = 160
    return cache
  }()
  @MainActor private static var pending: [String: PendingPalette] = [:]

  @MainActor static func of(_ artwork: Artwork?) -> ArtworkPalette {
    guard let artwork else { return .brand }
    let keyString = "\(artwork.thumbhash ?? "")|\(artwork.color ?? "")"
    let key = keyString as NSString
    if let entry = cache.object(forKey: key) { return entry.palette }
    if let hash = artwork.thumbhash {
      if let decoded = ArtworkLoader.shared.memoryThumbHash(for: hash) {
        let made = make(from: decoded.pixels, fallbackColor: artwork.color)
        cache.setObject(Entry(made), forKey: key)
        return made
      }
      let slot: PendingPalette
      if let existing = pending[keyString] {
        slot = existing
      } else {
        slot = PendingPalette()
        pending[keyString] = slot
        let color = artwork.color
        Task {
          let decoded = await ArtworkLoader.shared.thumbHash(hash)
          let made = await Task.detached(priority: .userInitiated) {
            Self.make(from: decoded.pixels, fallbackColor: color)
          }.value
          cache.setObject(Entry(made), forKey: key)
          pending[keyString] = nil
          slot.ready = true
        }
      }
      _ = slot.ready
      let base = artwork.color.flatMap(RGB.init(hex:)) ?? ThumbHash.averageColor(base64: hash)
      let solid = base.map { backdropPixel($0, .dark) } ?? backdropColor(nil, .dark)
      return make(.solid(solid))
    }
    let made = make(.solid(backdropColor(artwork.color, .dark)))
    cache.setObject(Entry(made), forKey: key)
    return made
  }

  private static func make(from pixels: RGBAImage?, fallbackColor: String?) -> ArtworkPalette {
    let backdrop: Backdrop
    if var image = pixels {
      backdropPixels(&image, .dark)
      backdrop = Backdrop(image: image, rows: 3, columns: 3)
    } else {
      backdrop = .solid(backdropColor(fallbackColor, .dark))
    }
    return make(backdrop)
  }

  private static func make(_ backdrop: Backdrop, tint fixed: RGB? = nil) -> ArtworkPalette {
    let palette = CoverPalette(backdrop, tint: fixed)
    return ArtworkPalette(
      mesh: palette.mesh.map { Color($0) }, average: Color(palette.average), tint: Color(palette.tint), glass: Color(palette.glass),
      secondary: .white.opacity(palette.secondaryOpacity), isLight: palette.average.luminance > 0.35
    )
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

  private struct Loaded {
    var key: URL
    var image: UIImage
    var fallback: Bool
  }

  @State private var loaded: Loaded?
  @State private var decodedBlur: (hash: String, image: UIImage)?

  private struct TaskKey: Equatable {
    var cover: URL?
    var offline: Bool
  }

  var body: some View {
    let pixels = Int(points * WKInterfaceDevice.current().screenScale)
    let base = app.account?.serverURL
    let key = base.flatMap { makeArtworkURL(base: $0, artwork, pixels: pixels) }
    let offline = app.isOffline
    let loader = ArtworkLoader.shared
    let image = key.flatMap { loader.memoryImage(for: $0) } ?? (loaded?.key == key ? loaded?.image : nil)
    let thumbHash = artwork?.thumbhash
    let blur = image == nil
      ? (thumbHash.flatMap { loader.memoryThumbHash(for: $0)?.image } ?? (decodedBlur?.hash == thumbHash ? decodedBlur?.image : nil))
      : nil
    ZStack {
      if let image {
        Image(uiImage: image).resizable().scaledToFill().transition(.opacity)
      } else {
        placeholder(blur: blur)
      }
    }
    .aspectRatio(1, contentMode: .fit)
    .clipShape(shape)
    .opacity(faded ? Theme.fadedOpacity : 1)
    .saturation(faded ? 0 : 1)
    .task(id: image == nil ? thumbHash : nil) {
      guard let thumbHash, loader.memoryThumbHash(for: thumbHash) == nil else { return }
      let decoded = await loader.thumbHash(thumbHash)
      guard !Task.isCancelled, let placeholder = decoded.image else { return }
      decodedBlur = (thumbHash, placeholder)
    }
    .task(id: TaskKey(cover: key, offline: offline)) {
      guard !Task.isCancelled, let base, let key else { return }
      if loaded?.key == key, loaded?.fallback == false || offline { return }
      let preferred: UIImage?
      if let hit = loader.memoryImage(for: key) { preferred = hit }
      else if offline {
        await app.downloads.waitForRestore()
        guard !Task.isCancelled else { return }
        preferred = await loader.cachedImage(for: artwork, pixels: pixels, base: base)
      } else { preferred = await loader.image(artwork, pixels: pixels, base: base) }
      guard !Task.isCancelled else { return }
      if let preferred {
        loaded = Loaded(key: key, image: preferred, fallback: false)
        return
      }
      // Downloads retain these renditions. Try the closest adequate one first.
      if !offline { await app.downloads.waitForRestore() }
      let sizes = [160, 300]
      for size in sizes.filter({ $0 >= pixels }) + sizes.filter({ $0 < pixels }).reversed() {
        guard !Task.isCancelled else { return }
        if makeArtworkURL(base: base, artwork, pixels: size) == key { continue }
        if let hit = await loader.cachedImage(for: artwork, pixels: size, base: base), !Task.isCancelled {
          loaded = Loaded(key: key, image: hit, fallback: true)
          break
        }
      }
      guard !offline else { return }
      for delay in [Duration.milliseconds(1500), .seconds(4)] {
        do { try await Task.sleep(for: delay) } catch { return }
        guard !Task.isCancelled, !app.isOffline else { return }
        if let hit = await loader.image(artwork, pixels: pixels, base: base), !Task.isCancelled {
          loaded = Loaded(key: key, image: hit, fallback: false)
          return
        }
      }
    }
    .accessibilityHidden(true)
  }

  private var shape: AnyShape {
    circle ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
  }

  @ViewBuilder private func placeholder(blur: UIImage?) -> some View {
    if let blur {
      Image(uiImage: blur).resizable().scaledToFill()
    } else if let color = artwork?.color.flatMap(RGB.init(hex:)) ?? artwork?.thumbhash.flatMap(ThumbHash.averageColor(base64:)) {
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
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    let moving = animated && !reduceMotion && !dimmed && scenePhase == .active
    Group {
      if moving {
        TimelineView(.animation(minimumInterval: 1 / 8)) { context in
          mesh(at: context.date.timeIntervalSinceReferenceDate)
        }
      } else {
        mesh(at: 0)
      }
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

  private func mesh(at time: Double) -> some View {
    MeshGradient(width: 3, height: 3, points: Self.points(at: time), colors: palette.mesh, smoothsColors: true)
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
