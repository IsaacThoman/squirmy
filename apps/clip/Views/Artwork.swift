import ImageIO
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

private struct JamArtworkAPIKey: EnvironmentKey {
  static let defaultValue: JamAPI? = nil
}

extension EnvironmentValues {
  @Entry var jamBackdropEdge: Color? = nil
  /// Collection pages include the tab bar and mini-player in their bottom safe area.
  @Entry var jamArtworkBottomInset: CGFloat? = nil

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
  private struct Load {
    let task: Task<UIImage?, Never>
    var readers: Set<UUID>
  }
  private var inFlight: [String: Load] = [:]

  nonisolated static func key(origin: URL, artworkId: String, size: Int) -> String {
    "\(origin.absoluteString):\(artworkId):\(size)"
  }

  nonisolated func memoryImage(for key: String) -> UIImage? {
    memory.image(for: key)
  }

  func image(artworkId: String, size: Int, api: JamAPI) async -> UIImage? {
    guard !Task.isCancelled else { return nil }
    let key = Self.key(origin: api.invitation.origin, artworkId: artworkId, size: size)
    if let hit = memory.image(for: key) { return hit }
    let reader = UUID()
    let task: Task<UIImage?, Never>
    if let existing = inFlight[key]?.task {
      task = existing
      inFlight[key]?.readers.insert(reader)
    } else {
      let memory = self.memory
      task = Task.detached(priority: .userInitiated) {
        guard !Task.isCancelled, let data = try? await api.artwork(artworkId, size: size),
              !Task.isCancelled else { return nil }
        return Self.decode(data, maxPixels: size, key: key, into: memory)
      }
      inFlight[key] = Load(task: task, readers: [reader])
    }
    defer { release(reader, for: key) }
    return await withTaskCancellationHandler {
      await task.value
    } onCancel: {
      Task { await self.release(reader, for: key) }
    }
  }

  /// A fling can cancel a prefetch while a visible row or the player still
  /// needs the same image. Only the last reader can stop the HTTP request.
  private func release(_ reader: UUID, for key: String) {
    guard inFlight[key]?.readers.remove(reader) != nil, inFlight[key]?.readers.isEmpty == true else { return }
    inFlight.removeValue(forKey: key)?.task.cancel()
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

  static let jamAccent = jamColor(light: 0x5B439E, dark: 0x8B74F2, high: (0x46308A, 0xA291FF))
}

/// The full app's image pipeline knows the signed-in account. The guest uses only
/// public artwork and a small, memory-only cache shared by the player and catalog.
struct JamCover: View {
  let artwork: Artwork?
  var size = 160
  var radius: CGFloat = 5
  var artist = false
  var preview: UIImage? = nil
  @Environment(\.jamArtworkAPI) private var api
  @State private var loaded: (String, UIImage)?

  var body: some View {
    let key = api.flatMap { api in
      artwork.map { JamArtworkLoader.key(origin: api.invitation.origin, artworkId: $0.id, size: size) }
    }
    let image = key.flatMap { key in
      loaded?.0 == key ? loaded?.1 : JamArtworkLoader.shared.memoryImage(for: key)
    }
    let placeholder = Color.jamMuted.opacity(0.11)
    (artwork?.color.flatMap(RGB.init(hex:)).map(Color.init) ?? placeholder)
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        if let image = image ?? preview {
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
        guard let api, let artwork, let key, loaded?.0 != key else { return }
        // Another view can finish a request between layout and this task.
        // Retain the full rendition while visible, even if scrolling evicts
        // its cache entry. Otherwise the player can get stuck on a thumbnail.
        if let image = image ?? JamArtworkLoader.shared.memoryImage(for: key) {
          loaded = (key, image)
          return
        }
        guard let decoded = await JamArtworkLoader.shared.image(artworkId: artwork.id, size: size, api: api),
              !Task.isCancelled else { return }
        withAnimation(.easeInOut(duration: 0.25)) { loaded = (key, decoded) }
      }
  }
}

extension Color {
  static let jamText = jamColor(light: 0x211B2D, dark: 0xF5F2FF)
  static let jamMuted = jamColor(light: 0x625A70, dark: 0xA9A2B4, high: (0x433C4F, 0xD2CCDC))

  private static func jamColor(light: Int, dark: Int, high: (light: Int, dark: Int)? = nil) -> Color {
    Color(uiColor: UIColor { appearance in
      let contrast = appearance.accessibilityContrast == .high ? high : nil
      let hex = appearance.userInterfaceStyle == .dark ? (contrast?.dark ?? dark) : (contrast?.light ?? light)
      return UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat((hex >> 8) & 255) / 255,
                     blue: CGFloat(hex & 255) / 255, alpha: 1)
    })
  }
}

/// A still image of the cover's colours, like ArtworkBackdrop on iOS.
/// Decode once per cover. Clock ticks and volume changes do no image work.
struct JamBackdrop: View {
  let artwork: Artwork?
  var onEdge: ((Color) -> Void)?
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var picture: Picture?

  // ThumbHashes are safe, tiny local images. Keep them across pushes and
  // player transitions, separate from the large decoded covers.
  private final class Picture: Sendable {
    let image: CGImage
    let top: RGB
    init(_ image: CGImage, top: RGB) { self.image = image; self.top = top }
  }

  private static let cache: NSCache<NSString, Picture> = {
    let cache = NSCache<NSString, Picture>()
    cache.countLimit = 64
    return cache
  }()

  private struct Key: Hashable {
    let hash: String?
    let dark: Bool
    let color: String?
  }

  var body: some View {
    let appearance: BackdropAppearance = scheme == .dark ? .dark : .light
    let color = artwork?.color.flatMap(RGB.init(hex:)) ?? RGB(0x3f, 0x48, 0x54)
    let flat = Color(backdropPixel(color, appearance, vibrant: false))
    let key = Key(hash: reduceTransparency ? nil : artwork?.thumbhash, dark: scheme == .dark, color: artwork?.color)
    flat
      .animation(reduceMotion ? nil : .easeInOut(duration: 0.6), value: color)
      .overlay {
        if let picture, !reduceTransparency {
          Image(decorative: picture.image, scale: 1).resizable().interpolation(.high).scaledToFill()
            .id(ObjectIdentifier(picture)).transition(.opacity)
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
        guard let hash = key.hash else {
          picture = nil
          onEdge?(flat)
          return
        }
        let id = (key.dark ? "d" + hash : "l" + hash) as NSString
        if let hit = Self.cache.object(forKey: id) {
          picture = hit
          onEdge?(Color(hit.top))
          return
        }
        let next = await Task.detached(priority: .userInitiated) { Self.decode(hash, appearance) }.value
        if let next { Self.cache.setObject(next, forKey: id) }
        guard !Task.isCancelled else { return }
        onEdge?(next.map { Color($0.top) } ?? flat)
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.6)) { picture = next }
      }
  }

  private nonisolated static func decode(_ hash: String, _ appearance: BackdropAppearance) -> Picture? {
    guard var pixels = ThumbHash.decode(base64: hash) else { return nil }
    backdropPixels(&pixels, appearance, vibrant: false)
    guard let data = CGDataProvider(data: Data(pixels.pixels) as CFData),
          let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    guard let image = CGImage(width: pixels.width, height: pixels.height, bitsPerComponent: 8, bitsPerPixel: 32,
                   bytesPerRow: pixels.width * 4, space: space,
                   bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                   provider: data, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return nil }
    return Picture(image, top: Backdrop(image: pixels, rows: 2, columns: 2).top)
  }
}

struct CoverButton<Content: View>: View {
  let artwork: Artwork?
  let title: String
  var credit: String? = nil
  var artworks: [Artwork] = []
  @ViewBuilder let content: () -> Content
  @Environment(\.jamArtworkBottomInset) private var bottom
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var source
  @State private var presenting = false

  var body: some View {
    let covers = JamArtworkLayout.covers(artwork, alternatives: artworks)
    if covers.isEmpty {
      content()
    } else {
      Button {
        UISelectionFeedbackGenerator().selectionChanged()
        present(true)
      } label: { content().contentShape(Rectangle()) }
      .buttonStyle(.plain)
      .accessibilityLabel("Artwork for \(title)")
      .accessibilityHint("Shows the artwork larger")
      .accessibilityAddTraits(.isImage)
      .matchedTransitionSource(id: "cover", in: source)
      .fullScreenCover(isPresented: $presenting) {
        let viewer = JamArtworkViewer(covers: covers, title: title, credit: credit, bottom: bottom ?? 0) {
          present(false)
        }
        .environment(\.jamArtworkPage, true)
        .interactiveDismissDisabled()
        .presentationBackground(.clear)
        if reduceMotion {
          viewer
        } else {
          viewer.navigationTransition(.zoom(sourceID: "cover", in: source))
        }
      }
    }
  }

  private func present(_ show: Bool) {
    var transaction = Transaction()
    transaction.disablesAnimations = reduceMotion
    withTransaction(transaction) { presenting = show }
  }
}

/// Keep the page's decoded cover visible while the larger rendition arrives.
/// A mosaic uses the same first four distinct covers in the same order.
private struct JamViewedArtwork: View {
  let covers: [Artwork]
  let side: CGFloat
  @Environment(\.displayScale) private var scale
  @Environment(\.jamArtworkAPI) private var api

  var body: some View {
    if covers.count == 4 {
      VStack(spacing: 0) {
        HStack(spacing: 0) { tile(covers[0], side / 2); tile(covers[1], side / 2) }
        HStack(spacing: 0) { tile(covers[2], side / 2); tile(covers[3], side / 2) }
      }
    } else if let cover = covers.first {
      tile(cover, side)
    }
  }

  private func tile(_ item: Artwork, _ width: CGFloat) -> some View {
    let pixels = width * scale * (covers.count == 4 ? 1 : 2)
    let size = artSizes.first { CGFloat($0) >= pixels } ?? 1200
    let preview = api.flatMap { api in
      artSizes.reversed().lazy.compactMap { size in
        let key = JamArtworkLoader.key(origin: api.invitation.origin, artworkId: item.id, size: size)
        return JamArtworkLoader.shared.memoryImage(for: key)
      }.first
    }
    return JamCover(artwork: item, size: size, radius: 0, preview: preview)
      .frame(width: width, height: width)
  }
}

private struct JamArtworkViewer: View {
  let covers: [Artwork]
  let title: String
  let credit: String?
  let bottom: CGFloat
  let dismiss: () -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var type
  @State private var transform = JamArtworkTransform.fit
  @State private var pull: CGFloat = 0
  @State private var shown = false
  @State private var closing = false
  private var ink = CatalogInk()

  var body: some View {
    GeometryReader { safe in
      GeometryReader { window in
        let insets = safe.safeAreaInsets
        let layout = JamArtworkLayout(size: window.size, top: insets.top, bottom: max(bottom, insets.bottom))
        viewer(layout.frame, in: window.size, insets: insets)
          .onChange(of: window.size) { transform = .fit; pull = 0 }
      }
      .ignoresSafeArea()
    }
    .accessibilityAction(.escape, close)
    .onAppear {
      withAnimation(.easeOut(duration: reduceMotion ? 0.16 : 0.24)) { shown = true }
    }
  }

  private func viewer(_ frame: CGRect, in size: CGSize, insets: EdgeInsets) -> some View {
    let scale = transform.scale
    let away = max(pull, hypot(transform.x, transform.y))
    let chrome = shown ? max(0, min(1 - away / 36, 1 - (scale - 1) / 0.1)) : 0
    return ZStack(alignment: .top) {
      JamBackdrop(artwork: covers.first)
        .opacity(shown ? 1 - 0.65 * min(1, pull / 320) : 0)
      JamViewedArtwork(covers: covers, side: frame.width)
        .frame(width: frame.width, height: frame.height)
        .clipShape(RoundedRectangle(cornerRadius: 12 / scale))
        .scaleEffect(scale)
        .position(x: frame.midX + transform.x, y: frame.midY + transform.y + pull)
        .opacity(reduceMotion && !shown ? 0 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Artwork for \(title)")
        .accessibilityAddTraits(.isImage)
        .accessibilityAction(named: transform.zoomed ? "Zoom Out" : "Zoom In") {
          let center = CGPoint(x: frame.midX, y: frame.midY)
          transform = transform.doubleTap(at: center, in: frame)
        }
        .accessibilityAction(named: "Close", close)
      caption.padding(.horizontal, 22).offset(y: frame.maxY + 18)
        .opacity(chrome)
      JamArtworkInput(frame: frame, transform: $transform, pull: $pull, reduceMotion: reduceMotion, close: close)
        .frame(width: size.width, height: size.height)
        .accessibilityHidden(true)
      Button(action: close) {
        Image(systemName: "xmark").font(.system(size: 20))
          .frame(width: 30, height: 30).contentShape(Rectangle())
      }
      .buttonStyle(.glass).buttonBorderShape(.circle)
      .dynamicTypeSize(...DynamicTypeSize.large)
      .accessibilityLabel("Close")
      .frame(width: 44, height: 44)
      .position(x: size.width - max(22, insets.trailing + 12) - 22, y: insets.top + 28)
      .opacity(chrome)
      .allowsHitTesting(chrome > 0)
    }
    .frame(width: size.width, height: size.height)
    .foregroundStyle(ink.text)
    .tint(ink.text)
    .allowsHitTesting(!closing)
  }

  private var caption: some View {
    let scale = LyricBreaks.fontScale(for: UIContentSizeCategory(type))
    return VStack(spacing: 3) {
      Text(title).font(.system(size: 18 * min(1.3, scale), weight: .bold)).tracking(-0.3)
      if let credit, !credit.isEmpty {
        Text(credit).font(.system(size: 15 * min(1.6, scale), weight: .medium))
          .foregroundStyle(ink.muted)
      }
    }
    .lineLimit(1)
  }

  private func close() {
    guard !closing else { return }
    closing = true
    if reduceMotion {
      withAnimation(.easeOut(duration: 0.16)) { shown = false } completion: { dismiss() }
    } else {
      withAnimation(.timingCurve(0.3, 0, 0.2, 1, duration: 0.26)) {
        shown = false
        transform = .fit
        pull = 0
      }
      dismiss()
    }
  }
}

/// The viewer owns a single continuous gesture across one- and two-finger
/// movement. The close button is above this surface and has its own target.
private struct JamArtworkInput: UIViewRepresentable {
  let frame: CGRect
  @Binding var transform: JamArtworkTransform
  @Binding var pull: CGFloat
  let reduceMotion: Bool
  let close: () -> Void

  private var motion: Animation? {
    reduceMotion ? nil : .timingCurve(0.2, 0.9, 0.25, 1, duration: 0.24)
  }

  func makeCoordinator() -> Drag { Drag(self) }

  func makeUIView(context: Context) -> UIView {
    let view = UIView()
    view.isMultipleTouchEnabled = true
    let drag = context.coordinator
    let single = UITapGestureRecognizer(target: drag, action: #selector(Drag.tap))
    let double = UITapGestureRecognizer(target: drag, action: #selector(Drag.tap))
    double.numberOfTapsRequired = 2
    single.require(toFail: double)
    for tap in [single, double] {
      tap.require(toFail: drag)
      view.addGestureRecognizer(tap)
    }
    view.addGestureRecognizer(drag)
    return view
  }

  func updateUIView(_ view: UIView, context: Context) {
    context.coordinator.input = self
  }

  final class Drag: UIGestureRecognizer {
    var input: JamArtworkInput
    private var fingers = Set<UITouch>()
    private var previous: JamArtworkContact?
    private var dismissal: (y: CGFloat, time: TimeInterval)?

    init(_ input: JamArtworkInput) {
      self.input = input
      super.init(target: nil, action: nil)
    }

    private var contact: JamArtworkContact? {
      JamArtworkContact(fingers.map { $0.location(in: view) })
    }

    @objc func tap(_ recognizer: UITapGestureRecognizer) {
      let point = recognizer.location(in: view)
      if recognizer.numberOfTapsRequired == 2 {
        withAnimation(input.motion) { input.transform = input.transform.doubleTap(at: point, in: input.frame) }
      } else if !input.transform.zoomed && !input.frame.contains(point) {
        input.close()
      }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      fingers.formUnion(touches)
      previous = contact
      guard fingers.count >= 2 else { return }
      if dismissal != nil {
        dismissal = nil
        withAnimation(input.motion) { input.pull = 0 }
      }
      if state == .possible { state = .began }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
      guard let from = previous, let to = contact else { return }
      if state == .possible {
        guard hypot(to.point.x - from.point.x, to.point.y - from.point.y) >= 6 else { return }
        if input.transform.startsDismissal(from: from, to: to) {
          dismissal = (from.point.y - input.pull, event.timestamp)
        }
        state = .began
      }
      if let dismissal {
        input.pull = max(0, to.point.y - dismissal.y)
      } else {
        input.transform = input.transform.moving(from: from, to: to, in: input.frame)
      }
      previous = to
      state = .changed
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
      fingers.subtract(touches)
      previous = contact
      guard fingers.isEmpty else { return }
      guard state != .possible else { state = .failed; return }
      if let dismissal, JamArtworkTransform.dismisses(distance: input.pull, elapsed: event.timestamp - dismissal.time) {
        input.close()
      } else {
        settle()
      }
      state = .ended
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
      settle()
      state = .cancelled
    }

    private func settle() {
      withAnimation(input.motion) {
        input.pull = 0
        input.transform = input.transform.resting(in: input.frame)
      }
    }

    override func reset() {
      super.reset()
      fingers.removeAll()
      previous = nil
      dismissal = nil
    }
  }
}
