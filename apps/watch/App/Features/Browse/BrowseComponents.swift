import SwiftUI

// MARK: Titles

extension View {
  /**
   * A browsing screen's title, large and white as Apple's "Music" is: it sits under the clock
   * at the top of the list and tucks into the bar as the list scrolls. The app's lavender
   * accent stays for controls; a title is not one.
   *
   * At accessibility text sizes the bar between the back and Now Playing buttons has no room
   * for a title ("Setting…"): with `inContent`, the bar's title is left empty there and the
   * screen's first row, a `ContentTitle`, shows it whole.
   */
  func browseTitle(_ title: String, inContent: Bool = false) -> some View {
    modifier(BrowseTitle(title: title, inContent: inContent, large: true))
  }

  /// A menu page's title (Add to Playlist, Sleep Timer, Share) in the bar's usual place; at
  /// accessibility sizes, where the bar would clip it, in a `ContentTitle` instead.
  func pageTitle(_ title: String) -> some View {
    modifier(BrowseTitle(title: title, inContent: true, large: false))
  }

  /// At accessibility text sizes the bar's title and buttons are large and rows scroll right
  /// under them: a hard edge there, so a title or a row never reads over another.
  func largeTextScrollEdge() -> some View {
    modifier(LargeTextScrollEdge())
  }
}

private struct LargeTextScrollEdge: ViewModifier {
  @Environment(\.dynamicTypeSize) private var typeSize

  func body(content: Content) -> some View {
    content.scrollEdgeEffectStyle(typeSize.isAccessibilitySize ? .hard : nil, for: .top)
  }
}

private struct BrowseTitle: ViewModifier {
  let title: String
  let inContent: Bool
  let large: Bool
  @Environment(\.dynamicTypeSize) private var typeSize

  func body(content: Content) -> some View {
    content
      .navigationTitle(inContent && typeSize.isAccessibilitySize ? "" : title)
      .toolbarTitleDisplayMode(large ? .large : .automatic)
      .toolbarForegroundStyle(Theme.text, for: .navigationBar)
      .largeTextScrollEdge()
  }
}

/**
 * A screen's title as its first row, at accessibility text sizes only (where the bar has no room;
 * see `browseTitle(_:inContent:)`): large, bold, wrapping as far as it needs.
 */
struct ContentTitle: View {
  let title: String
  @Environment(\.dynamicTypeSize) private var typeSize

  init(_ title: String) {
    self.title = title
  }

  var body: some View {
    if typeSize.isAccessibilitySize {
      Text(title)
        .font(.title3.weight(.bold))
        .foregroundStyle(Theme.text)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 4)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 2, trailing: 4))
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("contentTitle")
    }
  }
}

// MARK: Rows

/// The gray of the watch's own list platters, for rows drawn outside a `List` (Home).
enum Platter {
  static let fill = Color(hex: 0x22_22_24)
  static let pressed = Color(hex: 0x30_30_33)
}

/// A row drawn as a list platter in a `ScrollView`: full width, rounded, darker under the finger.
struct PlatterButtonStyle: ButtonStyle {
  var minHeight: CGFloat = 52

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
      .background(configuration.isPressed ? Platter.pressed : Platter.fill, in: RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
      .animation(.snappy(duration: 0.15), value: configuration.isPressed)
      .contentShape(RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
  }
}

extension View {
  /// A list platter's look outside a `List`, for a row whose button style is taken (`actionMenu`'s hold).
  func platter(minHeight: CGFloat = 52) -> some View {
    padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
      .background(Platter.fill, in: RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
      .contentShape(RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
  }
}

/**
 * An album, playlist, mix or artist in a list: its cover (round for an artist), its title with
 * the explicit badge, a line under it, and whether it is on the watch. Gray when none of it can play.
 */
struct CollectionRow: View {
  let title: String
  var subtitle: String?
  var explicit = false
  var download: DownloadState = .none
  var faded = false
  var pinned = false
  var art: CollectionArt
  /// A smaller cover and tighter padding, where many results should fit (Search).
  var compact = false
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let side: CGFloat = compact ? 32 : 38
    let stacked = typeSize.isAccessibilitySize && ScreenSize.isSmallOrRegular
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: compact ? 8 : 9))
    layout {
      art.view(points: side)
        .frame(width: side, height: side)
        .opacity(faded ? Theme.fadedOpacity : 1)
        .saturation(faded ? 0 : 1)
      VStack(alignment: .leading, spacing: 1) {
        titleText
          .font(compact ? .subheadline : .body)
          .foregroundStyle(faded ? Theme.quiet : Theme.text)
          .lineLimit(2)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let subtitle, !subtitle.isEmpty {
          // The pin and download glyphs end the subtitle's line, so the title has the row's whole
          // width (a long word no longer breaks with a hyphen on the small watches).
          HStack(spacing: 4) {
            Text(subtitle)
              .font(.footnote)
              .foregroundStyle(faded ? Theme.quiet.opacity(0.8) : Theme.secondary)
              .lineLimit(1)
              .minimumScaleFactor(compact ? 0.85 : 1)
            Spacer(minLength: 0)
            glyphs
          }
        }
      }
      if subtitle?.isEmpty ?? true { glyphs }
    }
    .padding(.vertical, compact ? 0 : 2)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityText)
    .accessibilityAddTraits(.isButton)
  }

  @ViewBuilder private var glyphs: some View {
    if pinned {
      Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(Theme.quiet).accessibilityHidden(true)
    }
    DownloadGlyph(state: download)
  }

  private var titleText: Text {
    guard explicit else { return Text(title) }
    return Text("\(title) \(Text(Image(systemName: "e.square.fill")).foregroundStyle(Theme.quiet))")
  }

  private var accessibilityText: String {
    var parts = [title]
    if explicit { parts.append("Explicit") }
    if let subtitle, !subtitle.isEmpty { parts.append(subtitle) }
    if pinned { parts.append("Pinned") }
    if let download = download.label { parts.append(download) }
    if faded { parts.append("Unavailable") }
    return parts.joined(separator: ", ")
  }
}

/**
 * What stands for a collection, the same picture as on the phone and the web: a cover, a round
 * portrait, a playlist's mosaic (or its made cover while it has no covers), a mix's made cover,
 * or Liked Songs' heart.
 */
enum CollectionArt {
  case cover(Artwork?, symbol: String = "square.stack")
  case portrait(Artwork?)
  case playlist(String, [Artwork])
  /// A mix's: its name (`MixSummary.coverName`) on its first cover's colour over a row of its covers.
  case made(String, [Artwork])
  case liked

  /// `square` draws a portrait as a rounded square too, for a grid of one tile shape.
  @MainActor @ViewBuilder func view(points: CGFloat, cornerRadius: CGFloat? = nil, square: Bool = false) -> some View {
    let radius = cornerRadius ?? max(5, points * 0.12)
    switch self {
    case .cover(let artwork, let symbol): CoverView(artwork: artwork, points: points, cornerRadius: radius, symbol: symbol)
    case .portrait(let artwork) where square: CoverView(artwork: artwork, points: points, cornerRadius: radius, symbol: "music.mic")
    case .portrait(let artwork): CoverView(artwork: artwork, points: points, circle: true, symbol: "music.mic")
    case .playlist(let name, let artworks) where artworks.isEmpty: MadeCover(name: name, artworks: [], points: points, cornerRadius: radius)
    case .playlist(_, let artworks): MosaicCover(artworks: artworks, points: points, cornerRadius: radius)
    case .made(let name, let artworks): MadeCover(name: name, artworks: artworks, points: points, cornerRadius: radius)
    case .liked: LikedSongsTile(cornerRadius: radius)
    }
  }

  var isRound: Bool { if case .portrait = self { true } else { false } }
}

/**
 * A made cover (client-core's `cover-art`, SquirmyKit's `CollectionCovers`): a mix's, or a
 * playlist's with no covers. Its name in white at the top left on one colour of its first cover
 * (a deep neutral without one), over a row of up to three of its covers, in the phone's
 * proportions (`MadeCoverLayout`). In a row too small to read a name in (under 72 points), the
 * name gives way and the rest of the picture stays. Never one album's cover standing for a mix.
 */
struct MadeCover: View {
  let name: String
  let artworks: [Artwork]
  var points: CGFloat
  var cornerRadius: CGFloat = 8

  var body: some View {
    let covers = Self.unique(artworks)
    let layout = MadeCoverLayout(size: Double(points))
    let row = Array(covers.prefix(CollectionCovers.madeCount))
    ZStack(alignment: .topLeading) {
      Color(CollectionCovers.artTone(color: covers.first?.color, thumbhash: covers.first?.thumbhash))
      if Double(points) >= MadeCoverLayout.nameMinimum {
        Text(name)
          .font(.system(size: layout.font, weight: .bold))
          .lineLimit(layout.lines)
          .minimumScaleFactor(0.7)
          .foregroundStyle(.white)
          .frame(width: points - layout.inset * 2, alignment: .topLeading)
          .offset(x: layout.inset, y: layout.top)
      }
      if !row.isEmpty {
        HStack(spacing: layout.gap) {
          ForEach(row, id: \.id) { artwork in
            CoverView(artwork: artwork, points: layout.tile, cornerRadius: layout.tileRadius)
          }
        }
        .offset(x: layout.inset, y: points - layout.inset - layout.tile)
      }
    }
    .frame(width: points, height: points)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .accessibilityHidden(true)
  }

  /// Each picture once, as a mosaic shows them.
  static func unique(_ artworks: [Artwork]) -> [Artwork] {
    var seen = Set<String>()
    return artworks.filter { seen.insert($0.id).inserted }
  }
}

/**
 * A playlist's cover: four of its covers in a square when it has four, else its first, as the
 * iPhone app draws them.
 */
struct MosaicCover: View {
  let artworks: [Artwork]
  var points: CGFloat
  var cornerRadius: CGFloat = 8
  var symbol = "music.note.list"

  var body: some View {
    Group {
      if artworks.count >= 4 {
        Grid(horizontalSpacing: 0, verticalSpacing: 0) {
          GridRow {
            CoverView(artwork: artworks[0], points: points / 2, cornerRadius: 0)
            CoverView(artwork: artworks[1], points: points / 2, cornerRadius: 0)
          }
          GridRow {
            CoverView(artwork: artworks[2], points: points / 2, cornerRadius: 0)
            CoverView(artwork: artworks[3], points: points / 2, cornerRadius: 0)
          }
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
      } else {
        CoverView(artwork: artworks.first, points: points, cornerRadius: cornerRadius, symbol: symbol)
      }
    }
    .accessibilityHidden(true)
  }
}

// MARK: Headers and See All

/// A section's title in a browsing list: white and a little bold, as Apple's "Top Songs".
struct BrowseHeader: View {
  let title: String
  /// Less room above it, where results should fit (Search).
  var compact = false
  var body: some View {
    Text(title)
      .font(.footnote.weight(.semibold))
      .foregroundStyle(Theme.text)
      .lineLimit(2)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.leading, 6)
      .padding(.top, compact ? 2 : 10)
      .accessibilityAddTraits(.isHeader)
  }
}

/// "See All" under a section, pushing the whole list.
struct SeeAllLink: View {
  let route: Route
  var label = "See all"
  /// For VoiceOver: what it shows all of.
  var subject: String

  var body: some View {
    NavigationLink(value: route) {
      Text(label).font(.body.weight(.semibold)).frame(maxWidth: .infinity)
    }
    .buttonStyle(.glass)
    .accessibilityLabel("\(label) \(subject)")
  }
}

extension View {
  /// A See All in a `List`, where the glass button style does not apply: an inset capsule on
  /// the row, as the one on a scrolling page looks (and as Apple's lists draw theirs).
  func seeAllRow() -> some View {
    listRowBackground(Capsule().fill(Theme.surface).padding(.horizontal, 10))
  }
}

// MARK: Page actions

/**
 * The round glass buttons at the top of a page's list: Shuffle, the heart, Download, Similar songs.
 * One line, one thumb; each says what it does to VoiceOver.
 */
struct PageActionButton: View {
  let symbol: String
  let label: String
  var active = false
  var tint: Color = Theme.accent
  var busy = false
  var progress: Double?
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      ZStack {
        if let progress {
          ProgressRing(progress: max(0.04, progress), lineWidth: 2.5, color: tint, track: .white.opacity(0.18)).padding(5)
          Image(systemName: "stop.fill").font(.system(size: 10, weight: .bold)).foregroundStyle(tint)
        } else if busy {
          ProgressView().controlSize(.small)
        } else {
          Image(systemName: symbol)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(active ? tint : .white)
            .contentTransition(.symbolEffect(.replace))
            .symbolEffect(.bounce, value: active)
        }
      }
      .frame(maxWidth: .infinity, minHeight: 40)
      .contentShape(Capsule())
    }
    .buttonStyle(.glass)
    .accessibilityLabel(label)
  }
}

// MARK: Grid

/// A square tile of the Library's grids: a cover, a round portrait or Liked Songs' heart, with nothing written over it.
struct ArtTile: View {
  let art: CollectionArt
  var side: CGFloat

  var body: some View {
    art.view(points: side, cornerRadius: art.isRound ? nil : 8)
      .frame(width: side, height: side)
      .shadow(color: .black.opacity(0.3), radius: 3, y: 1)
  }
}

// MARK: Screen states

/// A screen's first load, error and empty states, in one place for every list.
extension EmptyStateView {
  /// A browse screen that could not load with nothing saved. An unreachable server says so (the
  /// downloads still play); being offline and other failures read as `failed` says.
  static func loadFailed(_ error: APIError, retry: @escaping () -> Void) -> EmptyStateView {
    guard error.isConnectivity, error != .offline, error.code != "offline" else { return .failed(error, retry: retry) }
    return EmptyStateView(
      title: "Can’t reach your server", message: "This hasn’t been saved on your watch yet. Downloads still play.", symbol: "wifi.exclamationmark",
      action: ("Try again", "arrow.clockwise", retry)
    )
  }
}

struct LoadState: View {
  /// Nothing is shown yet and the first answer is on its way.
  var isLoading: Bool
  var error: APIError?
  var isEmpty: Bool
  var empty: EmptyStateView
  var skeleton = AnyView(SkeletonRows(count: 4))
  let retry: () -> Void

  var body: some View {
    Group {
      if let error {
        EmptyStateView.loadFailed(error, retry: retry)
      } else if isEmpty {
        empty
      } else if isLoading {
        skeleton
      }
    }
    .listRowBackground(Color.clear)
  }
}

extension AlbumSummary {
  /// Gray in a list: nothing of it plays for this account (or its artist is blocked).
  @MainActor func isFaded(_ app: AppModel) -> Bool {
    if app.isArtistBlocked(artists) { return true }
    return switch availability {
    case .none: true
    case .onDemand: !(app.user?.isRequester ?? false)
    case .partial, .full: false
    }
  }

  /// "Album · 2019", "EP · 2024", "Single".
  var kindAndYear: String {
    let kind = switch type {
    case .album, .other: "Album"
    case .ep: "EP"
    case .single: "Single"
    case .compilation: "Compilation"
    case .live: "Live"
    case .soundtrack: "Soundtrack"
    }
    return [kind, year.map(String.init)].compactMap { $0 }.joined(separator: " · ")
  }
}

extension PlaylistSummary {
  /// "12 songs · Isaac" for someone else's, "12 songs" for one's own.
  @MainActor func detail(_ app: AppModel) -> String {
    let songs = plural(trackCount, "song")
    guard !ownerName.isEmpty, ownerId != app.account?.userId else { return songs }
    return "\(songs) · \(ownerName)"
  }
}
