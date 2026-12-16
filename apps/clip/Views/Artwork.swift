import SwiftUI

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
  @EnvironmentObject private var client: JamClient
  @State private var loaded: (String, UIImage)?
  private static let cache: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.totalCostLimit = 24 * 1024 * 1024
    return cache
  }()

  var body: some View {
    let key = "\(client.invitation.origin.absoluteString):\(artwork?.id ?? ""):\(size)"
    let placeholder = Color.jamMuted.opacity(0.11)
    (artwork?.color.flatMap(RGB.init(hex:)).map(Color.init) ?? placeholder)
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        if let (id, image) = loaded, id == key {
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
        guard let artwork else { return }
        if let image = Self.cache.object(forKey: key as NSString) {
          loaded = (key, image)
          return
        }
        guard let data = try? await client.api.artwork(artwork.id, size: size),
              let image = UIImage(data: data), !Task.isCancelled else { return }
        Self.cache.setObject(image, forKey: key as NSString, cost: Int(image.size.width * image.size.height) * 4)
        withAnimation(.easeInOut(duration: 0.25)) { loaded = (key, image) }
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
        let next = key.hash.flatMap { Self.decode($0, appearance) }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.6)) { image = next }
      }
  }

  private static func decode(_ hash: String, _ appearance: BackdropAppearance) -> CGImage? {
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
