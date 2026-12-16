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
/// public artwork and a small, memory-only cache shared between the three tabs.
struct JamCover: View {
  let artwork: Artwork?
  var size = 160
  var radius: CGFloat = 6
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
    Color(artwork?.color.flatMap(RGB.init(hex:)) ?? RGB(55, 52, 65))
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        if let (id, image) = loaded, id == key {
          Image(uiImage: image).resizable().scaledToFill()
        } else {
          Image(systemName: artist ? "person.fill" : "music.note")
            .resizable().scaledToFit()
            .scaleEffect(0.38).foregroundStyle(.white.opacity(0.65))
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

/// Use the same brightness-bounded ThumbHash colours as Now Playing on the phone.
struct JamBackdrop: View {
  let artwork: Artwork?
  let playing: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

  var body: some View {
    let palette = Backdrop.of(artwork ?? Artwork(id: "", color: "#483c68"))
    let animate = playing && !reduceMotion
    Group {
      if reduceTransparency {
        Color(palette.average)
      } else if #available(iOS 18.0, *) {
        let colors = palette.mesh.map(Color.init)
        TimelineView(.animation(minimumInterval: 1/15, paused: !animate)) { tick in
          let phase = tick.date.timeIntervalSinceReferenceDate
          let x = Float(0.5 + 0.2 * sin(phase * 0.19))
          let y = Float(0.5 + 0.2 * cos(phase * 0.13))
          MeshGradient(width: 3, height: 3, points: [
            [0, 0], [x, 0], [1, 0],
            [0, 1-y], [1-x, y], [1, 1-y],
            [0, 1], [x, 1], [1, 1],
          ], colors: colors)
        }
      } else {
        LinearGradient(colors: [Color(palette.top), Color(palette.bottom)], startPoint: .topLeading, endPoint: .bottomTrailing)
      }
    }
    .overlay(LinearGradient(colors: [.black.opacity(0.12), .black.opacity(0.38)], startPoint: .top, endPoint: .bottom))
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.65), value: artwork)
    .ignoresSafeArea()
    .accessibilityHidden(true)
  }
}
