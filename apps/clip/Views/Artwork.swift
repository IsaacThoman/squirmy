import ImageIO
import SwiftUI

private struct JamArtworkAPIKey: EnvironmentKey {
  static let defaultValue: JamAPI? = nil
}

extension EnvironmentValues {
  var jamArtworkAPI: JamAPI? {
    get { self[JamArtworkAPIKey.self] }
    set { self[JamArtworkAPIKey.self] = newValue }
  }
}

/// NSCache synchronizes access. Views can draw an already decoded rendition without an actor hop.
private final class JamDecodedCovers: @unchecked Sendable {
  private let cache: NSCache<NSString, UIImage>

  init() {
    cache = NSCache()
    cache.totalCostLimit = 24 * 1024 * 1024
  }

  func image(for key: String) -> UIImage? { cache.object(forKey: key as NSString) }

  func insert(_ bitmap: CGImage, for key: String) -> UIImage {
    let image = UIImage(cgImage: bitmap)
    cache.setObject(image, forKey: key as NSString, cost: bitmap.bytesPerRow * bitmap.height)
    return image
  }
}

/// Memory-only cover pipeline for the guest remote: synchronous NSCache reads,
/// in-flight fetch coalescing by key, and off-main-actor downsampled decoding.
actor JamArtworkLoader {
  static let shared = JamArtworkLoader()
  private nonisolated let memory = JamDecodedCovers()
  private var inFlight: [String: Task<UIImage?, Never>] = [:]

  nonisolated static func key(origin: URL, artworkId: String, size: Int) -> String {
    "\(origin.absoluteString):\(artworkId):\(size)"
  }

  nonisolated func memoryImage(for key: String) -> UIImage? {
    memory.image(for: key)
  }

  func image(artworkId: String, size: Int, api: JamAPI) async -> UIImage? {
    let key = Self.key(origin: api.invitation.origin, artworkId: artworkId, size: size)
    if let hit = memory.image(for: key) { return hit }
    if let existing = inFlight[key] { return await existing.value }
    let memory = self.memory
    let task = Task.detached(priority: .userInitiated) { () -> UIImage? in
      guard let data = try? await api.artwork(artworkId, size: size) else { return nil }
      return Self.decode(data, maxPixels: size, key: key, into: memory)
    }
    inFlight[key] = task
    let decoded = await task.value
    inFlight[key] = nil
    return decoded
  }

  private nonisolated static func decode(_ data: Data, maxPixels: Int, key: String, into memory: JamDecodedCovers) -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
          let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
          ] as CFDictionary)
    else { return nil }
    return memory.insert(bitmap, for: key)
  }
}

extension Color {
  init(_ color: RGB) {
    let rgb = color.unit
    self.init(red: rgb.red, green: rgb.green, blue: rgb.blue)
  }

  static let jamAccent = Color(uiColor: UIColor { appearance in
    appearance.userInterfaceStyle == .dark
      ? UIColor(red: 139/255, green: 116/255, blue: 242/255, alpha: 1)
      : UIColor(red: 91/255, green: 67/255, blue: 158/255, alpha: 1)
  })
}

/// The full app's image pipeline knows the signed-in account. The guest uses only
/// public artwork and a small, memory-only cache shared by the player and catalog.
struct JamCover: View {
  let artwork: Artwork?
  var size = 160
  var radius: CGFloat = 5
  var artist = false
  @Environment(\.jamArtworkAPI) private var api
  @State private var loaded: (String, UIImage)?

  var body: some View {
    let key = api.flatMap { api in
      artwork.map { JamArtworkLoader.key(origin: api.invitation.origin, artworkId: $0.id, size: size) }
    }
    let image = key.flatMap { key in
      JamArtworkLoader.shared.memoryImage(for: key) ?? (loaded?.0 == key ? loaded?.1 : nil)
    }
    let placeholder = Color.jamMuted.opacity(0.11)
    (artwork?.color.flatMap(RGB.init(hex:)).map(Color.init) ?? placeholder)
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        if let image {
          Image(uiImage: image).resizable().scaledToFill()
        } else {
          Image(systemName: artist ? "music.mic" : "music.note")
            .resizable().scaledToFit()
            .scaleEffect(artist ? 0.32 : 0.38).foregroundStyle(Color.jamMuted)
        }
      }
      .clipShape(RoundedRectangle(cornerRadius: artist ? 600 : radius, style: .continuous))
      .accessibilityHidden(true)
      .task(id: key) {
        guard let api, let artwork, let key else { return }
        if JamArtworkLoader.shared.memoryImage(for: key) != nil { return }
        guard let decoded = await JamArtworkLoader.shared.image(artworkId: artwork.id, size: size, api: api),
              !Task.isCancelled else { return }
        withAnimation(.easeInOut(duration: 0.25)) { loaded = (key, decoded) }
      }
  }
}

extension Color {
  static let jamText = jamColor(light: 0x211B2D, dark: 0xF5F2FF)
  static let jamMuted = jamColor(light: 0x625A70, dark: 0xA9A2B4)
  static let jamSwipeNext = Color(RGB(0x80, 0x71, 0xD4))
  static let jamSwipeQueue = Color(RGB(0x3D, 0x82, 0x6D))

  private static func jamColor(light: Int, dark: Int) -> Color {
    Color(uiColor: UIColor { appearance in
      let hex = appearance.userInterfaceStyle == .dark ? dark : light
      return UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat((hex >> 8) & 255) / 255,
                     blue: CGFloat(hex & 255) / 255, alpha: 1)
    })
  }
}

/// A still image of the cover's colours, like ArtworkBackdrop on iOS.
/// Decode once per cover. Clock ticks and volume changes do no image work.
struct JamBackdrop: View {
  let artwork: Artwork?
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var image: CGImage?

  private struct Key: Hashable {
    let hash: String?
    let dark: Bool
  }

  var body: some View {
    let appearance: BackdropAppearance = scheme == .dark ? .dark : .light
    let color = artwork?.color.flatMap(RGB.init(hex:)) ?? RGB(0x3f, 0x48, 0x54)
    let flat = Color(backdropPixel(color, appearance, vibrant: false))
    let key = Key(hash: reduceTransparency ? nil : artwork?.thumbhash, dark: scheme == .dark)
    flat
      .animation(reduceMotion ? nil : .easeInOut(duration: 0.6), value: color)
      .overlay {
        if let image, !reduceTransparency {
          Image(decorative: image, scale: 1).resizable().interpolation(.high).scaledToFill()
            .id(key).transition(.opacity)
        }
      }
      .clipped()
      .overlay {
        if contrast == .increased {
          (scheme == .dark ? Color.black : Color.white).opacity(0.5)
        }
      }
      .ignoresSafeArea()
      .allowsHitTesting(false)
      .accessibilityHidden(true)
      .task(id: key) {
        let next: CGImage?
        if let hash = key.hash {
          next = await Task.detached(priority: .userInitiated) {
            Self.decode(hash, appearance)
          }.value
        } else {
          next = nil
        }
        guard !Task.isCancelled else { return }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.6)) { image = next }
      }
  }

  private nonisolated static func decode(_ hash: String, _ appearance: BackdropAppearance) -> CGImage? {
    guard var pixels = ThumbHash.decode(base64: hash) else { return nil }
    backdropPixels(&pixels, appearance, vibrant: false)
    guard let data = CGDataProvider(data: Data(pixels.pixels) as CFData),
          let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    return CGImage(width: pixels.width, height: pixels.height, bitsPerComponent: 8, bitsPerPixel: 32,
                   bytesPerRow: pixels.width * 4, space: space,
                   bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                   provider: data, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
  }
}
