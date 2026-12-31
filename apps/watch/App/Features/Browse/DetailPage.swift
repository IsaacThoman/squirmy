import SwiftUI

private extension DynamicTypeSize {
  @MainActor var usesStackedHero: Bool { self >= (ScreenSize.isCompact ? .xxLarge : .xxxLarge) }
}

/**
 * An album, playlist, mix, Liked Songs or artist page, as Apple's are on the watch: a first
 * page that is the cover (or the artist's round portrait) with Play at the bottom left, the
 * "…" at the bottom right and the name between them; the crown or a swipe pages down to the
 * songs and the sections under them. The page indicator by the crown says there is more.
 */
struct DetailPager<Hero: View, Content: View>: View {
  /// The cover's colours, for a faint glow behind the first page.
  var palette: ArtworkPalette?
  @ViewBuilder var hero: () -> Hero
  @ViewBuilder var content: () -> Content
  @State private var page = DetailPagerHooks.initialPage
  @State private var id = UUID()
  @Environment(Navigator.self) private var navigator
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    TabView(selection: $page) {
      hero()
        .tag(0)
        .containerBackground(for: .tabView) { HeroGlow(palette: palette) }
      content()
        .tag(1)
        .containerBackground(for: .tabView) { HeroGlow(palette: palette, faint: true) }
    }
    .tabViewStyle(.verticalPage)
    .sensoryFeedback(.selection, trigger: page)
    // The cover page makes room for a toast itself; the songs page takes the layer's scrim.
    .onAppear { showsCover(page == 0) }
    .onChange(of: page) { _, page in showsCover(page == 0) }
    .onChange(of: typeSize) { showsCover(page == 0) }
    .onDisappear { showsCover(false) }
  }

  private func showsCover(_ shows: Bool) {
    // Stacked at the largest text sizes, its title can lie under a tall toast: the scrim stays.
    if shows && !typeSize.usesStackedHero { navigator.coverPages.insert(id) } else { navigator.coverPages.remove(id) }
  }
}

/// DEBUG `SQUIRMY_DETAIL_PAGE=1` opens detail pages on their songs, for screenshots.
private enum DetailPagerHooks {
  static var initialPage: Int {
    #if DEBUG
      Int(ProcessInfo.processInfo.environment["SQUIRMY_DETAIL_PAGE"] ?? "") ?? 0
    #else
      0
    #endif
  }
}

/// Behind a page about a cover: black, with the cover's colour glowing from the top.
private struct HeroGlow: View {
  var palette: ArtworkPalette?
  var faint = false

  var body: some View {
    ZStack {
      Color.black
      if let palette {
        RadialGradient(colors: [palette.average.opacity(faint ? 0.28 : 0.55), .clear], center: .top, startRadius: 0, endRadius: ScreenSize.height * 0.9)
      }
    }
    .ignoresSafeArea()
    .animation(.easeInOut(duration: 0.5), value: palette)
  }
}

/**
 * The first page of a detail page. `art` is drawn square (or round with `round`) in the room
 * left between the clock and the bottom row; Play and the "…" sit in the screen's bottom
 * corners as Apple's do, the title and the subtitle between them. A title too long for that
 * strip takes a line of its own across the screen above them (scrolling when longer still),
 * the art giving up that line.
 */
struct HeroPage<Art: View>: View {
  let title: String
  var subtitle: String?
  var explicit = false
  /// The artist page: a large round portrait that the buttons overlap.
  var round = false
  var palette: ArtworkPalette?
  var playLabel = "Play"
  var playSymbol = "play.fill"
  var canPlay = true
  /// What this page downloads as: while it downloads, its progress takes the subtitle's place, so a toast never has to cover the title.
  var download: (kind: DownloadKind, id: String)?
  let play: () -> Void
  let menu: MenuSubject?
  @ViewBuilder var art: () -> Art

  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// A toast at the foot: it takes the bottom row's place while it shows, so it never lies over the title.
  @Environment(\.toastInset) private var toastInset
  @Environment(AppModel.self) private var app
  /// The cover grows into place as the page arrives (watchOS pushes slide; this is the zoom's
  /// feel without replacing the system's navigation).
  @State private var arrived = false
  @State private var registeredDownload: (kind: DownloadKind, id: String)?
  /// The stacked layout's title and subtitle, measured: the art takes what they leave.
  @State private var textHeight: CGFloat = 60
  /// The title's width on one line, measured: wider than the strip between the buttons, it goes above them.
  @State private var titleWidth: CGFloat = 0
  @State private var bottomRowHeight: CGFloat = 0
  @ScaledMetric(relativeTo: .footnote) private var titleLine: CGFloat = 18

  private var downloadKey: String? { download.map { "\($0.kind.rawValue):\($0.id)" } }

  var body: some View {
    Group {
      // At the largest text sizes the corners have no room for a readable title: the page
      // stacks and scrolls instead, the whole title and subtitle wrapping under the art.
      if typeSize.usesStackedHero { stacked } else { cornered }
    }
    .onAppear {
      updateRegisteredDownload()
      guard !arrived else { return }
      withAnimation(Motion.spring(reduceMotion)?.delay(0.05)) { arrived = true }
    }
    .onChange(of: downloadKey) { _, _ in updateRegisteredDownload() }
    .onDisappear {
      if let prev = registeredDownload {
        app.downloads.pageShowsProgress(prev.kind, prev.id, visible: false)
        registeredDownload = nil
      }
    }
  }

  private func updateRegisteredDownload() {
    if let prev = registeredDownload, prev.kind == download?.kind, prev.id == download?.id { return }
    if let prev = registeredDownload { app.downloads.pageShowsProgress(prev.kind, prev.id, visible: false) }
    if let download {
      app.downloads.pageShowsProgress(download.kind, download.id, visible: true)
      registeredDownload = download
    } else {
      registeredDownload = nil
    }
  }

  /// For VoiceOver: how the download goes, while it does.
  private var downloadSpoken: String? {
    guard let download, let progress = app.downloads.progress(download.kind, download.id), progress.state != .done else { return nil }
    return DownloadStatusLine.spoken(progress, pause: app.downloads.pausedReason)
  }

  private var cornered: some View {
    GeometryReader { outer in
      let top = outer.safeAreaInsets.top
      GeometryReader { proxy in
        // A toast taller than the bottom row (one with a button) moves the art up to make room.
        let strip = proxy.size.width - 2 * (Metrics.side + Metrics.button + Metrics.spacing)
        let long = titleWidth > strip
        let metrics = Metrics(size: proxy.size, top: top, round: round, toast: toastInset, titleLine: titleLine, titleAbove: long, rowHeight: bottomRowHeight)
        ZStack(alignment: .top) {
          art()
            .frame(width: metrics.art, height: metrics.art)
            .clipShape(round ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: metrics.art * 0.06, style: .continuous)))
            .shadow(color: .black.opacity(0.45), radius: 10, y: 4)
            .scaleEffect(arrived || reduceMotion ? 1 : 0.82, anchor: .center)
            .opacity(arrived || reduceMotion ? 1 : 0.4)
            .padding(.top, metrics.artTop)
            .accessibilityHidden(true)
          bottomRow(metrics, titleAbove: long)
            .background(alignment: .bottom) {
              Text(explicit ? "\(title) \(Text(Image(systemName: "e.square.fill")))" : "\(title)")
                .font(.system(.footnote, weight: .bold))
                .fixedSize()
                .hidden()
                .accessibilityHidden(true)
                .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { titleWidth = $0 }
            }
            .opacity(toastInset > 0 ? 0 : 1)
            .allowsHitTesting(toastInset == 0)
            .animation(.easeInOut(duration: 0.2), value: toastInset > 0)
            .frame(maxHeight: .infinity, alignment: .bottom)
        }
        .frame(width: proxy.size.width, height: proxy.size.height)
        .animation(Motion.arrive(reduceMotion), value: metrics.art)
      }
      .ignoresSafeArea()
    }
    .accessibilityElement(children: .contain)
  }

  /// Play, the art and the "…" in a row, then the title and subtitle in full under them: the
  /// buttons always on the first screen, the art taking the height the measured title leaves
  /// (down to a third of the width), and the page scrolling for a title longer than that.
  private var stacked: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      let button = Metrics.button
      let beside = width - 2 * button - 20
      // A toast at the foot: the art gives it room, so the title moves up clear of it.
      let side = min(beside, max(width * 0.33, proxy.size.height - textHeight - 14 - toastInset))
      ScrollView {
        VStack(spacing: 6) {
          HStack(spacing: 6) {
            GlassCircleButton(symbol: playSymbol, label: "\(playLabel) \(title)", size: button, tint: palette?.glass) { play() }
              .disabled(!canPlay)
              .opacity(canPlay ? 1 : 0.45)
              .accessibilityIdentifier("playAlbum")
            art()
              .frame(width: side, height: side)
              .clipShape(round ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: side * 0.06, style: .continuous)))
              .shadow(color: .black.opacity(0.45), radius: 8, y: 3)
              .scaleEffect(arrived || reduceMotion ? 1 : 0.86)
              .frame(maxWidth: .infinity)
              .accessibilityHidden(true)
            Group {
              if let menu {
                MenuButton(menu, size: button, tint: palette?.glass)
                  .accessibilityIdentifier("pageMore")
              } else {
                Color.clear.frame(width: button, height: button)
              }
            }
          }
          VStack(spacing: 2) {
            Text(explicit ? "\(title) \(Text(Image(systemName: "e.square.fill")).foregroundStyle(.white.opacity(0.55)))" : "\(title)")
              .font(.headline)
              .foregroundStyle(.white)
            HeroSubtitle(text: subtitle, download: download, tint: palette?.tint ?? Theme.secondary, font: .footnote, wraps: true)
          }
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { textHeight = $0 }
          .accessibilityElement(children: .combine)
          .accessibilityLabel([title, explicit ? "Explicit" : nil, subtitle, downloadSpoken].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
          .accessibilityAddTraits(.isHeader)
          .accessibilitySortPriority(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 2)
        .padding(.bottom, 6 + toastInset)
        .animation(Motion.arrive(reduceMotion), value: toastInset)
      }
      .scrollIndicators(.hidden)
    }
    .accessibilityElement(children: .contain)
  }

  private func bottomRow(_ metrics: Metrics, titleAbove: Bool) -> some View {
    VStack(spacing: 2) {
      if titleAbove {
        heroTitle
          .padding(.horizontal, Metrics.side + 6)
          .accessibilityAddTraits(.isHeader)
      }
      HStack(alignment: .center, spacing: Metrics.spacing) {
        playButton
        VStack(spacing: 0) {
          if !titleAbove { heroTitle }
          HeroSubtitle(text: subtitle, download: download, tint: palette?.tint ?? Theme.secondary, font: .caption2)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(titleAbove ? [] : .isHeader)
        menuButton
      }
      .padding(.horizontal, Metrics.side)
    }
    .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { bottomRowHeight = $0 }
    .padding(.bottom, metrics.bottom)
  }

  private var heroTitle: some View {
    MarqueeText(text: title, explicit: explicit)
      .font(.system(.footnote, weight: .bold))
      .foregroundStyle(.white)
  }

  private var playButton: some View {
    GlassCircleButton(symbol: playSymbol, label: "\(playLabel) \(title)", size: Metrics.button, tint: palette?.glass) { play() }
      .disabled(!canPlay)
      .opacity(canPlay ? 1 : 0.45)
      .accessibilityIdentifier("playAlbum")
  }

  private var menuButton: some View {
    Group {
      if let menu {
        MenuButton(menu, size: Metrics.button, tint: palette?.glass)
          .accessibilityIdentifier("pageMore")
      } else {
        Color.clear.frame(width: Metrics.button, height: Metrics.button)
      }
    }
  }

  /// Where things go on this watch's screen, from Apple's album and artist pages.
  @MainActor private struct Metrics {
    static var button: CGFloat { ScreenSize.isLarge ? 36 : 32 }
    static var side: CGFloat { ScreenSize.isLarge ? 10 : 8 }
    static var spacing: CGFloat { ScreenSize.isRegular ? 0 : 4 }

    let art: CGFloat
    let artTop: CGFloat
    let bottom: CGFloat

    init(size: CGSize, top: CGFloat, round: Bool, toast: CGFloat, titleLine: CGFloat, titleAbove: Bool, rowHeight: CGFloat) {
      bottom = ScreenSize.isCompact ? 5 : 7
      let row = max(rowHeight, Self.button + (titleAbove ? titleLine + 2 : 0))
      if round {
        // A short artist name sits halfway down the button row. A long name starts above it.
        let nameBand = titleAbove ? row : (row + titleLine) / 2
        let bottomReserved = max(nameBand + 2, toast > 0 ? toast + 8 : 0)
        let start = top * 0.7
        let available = max(0, size.height - bottom - bottomReserved - start)
        art = min(size.width * 0.9, available)
        artTop = start + (available - art) / 2
      } else {
        let rowTop = size.height - bottom - max(row, toast > 0 ? toast + 4 : 0)
        art = max(44, min(size.width * 0.62, rowTop - top - 8))
        artTop = top + max(0, (rowTop - top - art) / 2 - 2)
      }
    }
  }
}

/// A detail page that is loading for the first time: its shape, shimmering.
struct HeroSkeleton: View {
  var round = false

  var body: some View {
    HeroPage(title: " ", round: round, canPlay: false, play: {}, menu: nil) {
      Group {
        if round { Circle().fill(Theme.surface) } else { RoundedRectangle(cornerRadius: 8).fill(Theme.surface) }
      }
      .shimmering()
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Loading")
  }
}

/// The details under an album's or a playlist's songs: "12 songs, 41 minutes", the year, the label.
struct DetailsFooter: View {
  let lines: [String]

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
        Text(line)
          .font(index == 0 ? .footnote.weight(.semibold) : .footnote)
          .foregroundStyle(index == 0 ? Theme.text.opacity(0.85) : Theme.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 6)
    .padding(.vertical, 6)
    .listRowBackground(Color.clear)
    .accessibilityElement(children: .combine)
  }
}

/// The line under a page's title: the subtitle, or while the page downloads how far it is ("3 of 12"),
/// that it waits (for Wi-Fi, a connection or room) or that it failed. Done, the subtitle keeps a small download glyph.
private struct HeroSubtitle: View {
  let text: String?
  let download: (kind: DownloadKind, id: String)?
  let tint: Color
  let font: Font
  var wraps = false
  @Environment(AppModel.self) private var app

  var body: some View {
    let progress = download.flatMap { app.downloads.progress($0.kind, $0.id) }
    if let progress, progress.state != .done {
      HStack(spacing: 4) {
        DownloadGlyph(state: DownloadState(progress), color: tint, size: 10)
        Text(DownloadStatusLine.short(progress, pause: app.downloads.pausedReason))
          .font(font.weight(.semibold))
          .foregroundStyle(progress.state == .failed ? Theme.danger : tint)
          .lineLimit(1)
          .minimumScaleFactor(0.85)
      }
      .accessibilityIdentifier("heroDownload")
    } else if let text, !text.isEmpty {
      HStack(spacing: 3) {
        Text(text).font(font).foregroundStyle(tint).lineLimit(wraps ? nil : 1)
        if progress?.state == .done {
          Image(systemName: "arrow.down.circle.fill").font(font).foregroundStyle(tint.opacity(0.8)).accessibilityHidden(true)
        }
      }
    }
  }
}

/// How a page's download goes, in few words (a header's line) and spoken.
enum DownloadStatusLine {
  static func short(_ progress: CollectionProgress, pause: DownloadPauseReason?) -> String {
    switch progress.state {
    case .failed: "Failed"
    case .done: "Downloaded"
    case .queued, .downloading:
      if let pause { pause == .offline ? "Waiting" : pause == .cellular ? "Wi-Fi needed" : "No room" }
      else if progress.total == 0 { "Getting ready…" }
      else { "\(progress.done) of \(progress.total)" }
    }
  }

  static func spoken(_ progress: CollectionProgress, pause: DownloadPauseReason?) -> String {
    switch progress.state {
    case .failed: "Download failed"
    case .done: "Downloaded"
    case .queued, .downloading:
      if let pause {
        switch pause {
        case .offline: "Download waiting for a connection"
        case .cellular: "Download waiting for Wi-Fi"
        case .storage: "Download paused, not enough room"
        }
      } else if progress.total == 0 { "Getting ready to download" }
      else { "Downloading \(progress.done) of \(plural(progress.total, "song"))" }
    }
  }
}
