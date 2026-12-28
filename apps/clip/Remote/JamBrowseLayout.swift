import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

enum JamPage: Hashable, Sendable {
  case liked
  case playlist(String)
  case mix(String)
  case similar(JamSimilarSeed)
  case album(String)
  case artist(String)
  case artistSongs(JamArtistSongList)
  case releases(String, ArtistSectionKey, String, artist: String, total: Int)
  case genre(String, total: Int)
  case collectionAlbums

  /// Mirror useBrowseBackLabel. Two copies of an album can have different
  /// origins, even within the same tab.
  var backTitle: String {
    switch self {
    case .album: "Album"
    case .artist: "Artist"
    case .liked, .playlist: "Playlist"
    case .mix, .similar, .artistSongs: "Songs"
    case .genre: "Genre"
    case .releases: "Releases"
    case .collectionAlbums: "On this server"
    }
  }
}

enum ArtistSongKind: String, CaseIterable, Sendable {
  case top = "Top Songs"
  case played = "Most Listened"
  case liked = "Liked Songs"

  var emptyMessage: String {
    switch self {
    case .top: "No top songs for this artist yet."
    case .played: "No songs by this artist have played in this session yet."
    case .liked: "No songs by this artist have been liked yet."
    }
  }
}

/// See All is a real step in the tab's path. Keep the ordering the visitor
/// opened and reuse the first page of likes only while it is still current.
struct JamArtistSongList: Hashable, Sendable {
  let artist: ArtistSummary
  let kind: ArtistSongKind
  let tracks: [TrackSummary]
  let nextCursor: String?
  let revision: Int?

  func initialLikes(at current: Int) -> Page<TrackSummary>? {
    guard kind == .liked, revision == current else { return nil }
    return Page(items: tracks, nextCursor: nextCursor)
  }

  func hash(into hasher: inout Hasher) {
    // NavigationStack hashes the whole path on a push. Avoid walking every song.
    hasher.combine(artist.id)
    hasher.combine(kind)
  }
}

extension Artwork {
  // Generated with mobile's gradientThumbhash(specialCovers[kind].colors).
  // Backdrops only. Never pass these local colours to an image loader.
  static let jamLikedBackdrop = Artwork(id: "special-liked", color: "#7862B4", thumbhash: "ISYKDwB/eHh/iIiHeIh4d4iIBwu+Tw8E")
  static let jamEmptyBackdrop = Artwork(id: "special-playlist", color: "#2E2C33", thumbhash: "zAcGBwCPiIiPd4d4h4eHiHeICAiJX08F")
}

extension LibraryItem {
  var jamPage: JamPage {
    switch self {
    case .album(let album, _, _): .album(album.id)
    case .artist(let artist, _, _): .artist(artist.id)
    case .playlist(let list, _, _): .playlist(list.id)
    case .mix(let mix, _, _): .mix(mix.id)
    case .liked: .liked
    }
  }

  var previewArtwork: Artwork? {
    switch self {
    case .album(let album, _, _): album.artwork
    case .artist(let artist, _, _): artist.image
    case .playlist(let list, _, _): list.artworks.first ?? .jamEmptyBackdrop
    case .mix(let mix, _, _): mix.artworks.first ?? .jamEmptyBackdrop
    case .liked: .jamLikedBackdrop
    }
  }
}

/// Only the tapped tile's public summary travels with the route. Never use
/// stale display data as a playback selection or an editing permission.
struct JamBrowsePreview: Hashable, Sendable {
  let item: LibraryItem
  let revision: Int

  func summary(at revision: Int) -> LibraryItem? {
    self.revision == revision ? item : nil
  }
}

/// The phone's gridLayout.ts and recentGrid.ts use whole-point covers, distributing
/// any remainder between the columns so the last one lands on the trailing gutter.
enum JamLibraryView: String, CaseIterable {
  case large, medium, small, list

  static func choices(width: CGFloat) -> [Self] {
    width >= 650 ? allCases : [.large, .medium, .list]
  }

  func effective(width: CGFloat, accessibility: Bool) -> Self {
    if accessibility { return .list }
    return self == .small && width < 650 ? .medium : self
  }

  /// Lists only apply in Library. Genre and release pages keep its last
  /// grid size, as in the installed app's chooseLibraryView.
  func gridSize(previous: Self) -> Self {
    self == .list ? (previous == .list ? .medium : previous) : self
  }
}

/// The installed app's tabTitleRow.ts and useFloatingNav. The title and the
/// widest Library controls must each clear the floating tabs by 12 points.
struct JamTabRow {
  let top: CGFloat
  let contentTop: CGFloat
  let titleWidth: CGFloat

  /// As in useTabChrome, keep space for the expanded bars even while they
  /// minimize. Changing the content height mid-fling moves the final row.
  static func bottomInset(window: CGFloat, topTabs: Bool) -> CGFloat {
    window + (topTabs ? 64 : 105) + endPadding
  }

  private static let endPadding: CGFloat = 16

  /// When the shell ignores the keyboard safe area, keep short search lists
  /// scrollable above a docked software keyboard without shifting for a
  /// floating iPad keyboard.
  static func keyboardBottomInset(content: CGFloat?, window: CGRect, keyboard: CGRect) -> CGFloat? {
    let intersection = window.intersection(keyboard)
    guard !intersection.isNull, !intersection.isEmpty, abs(keyboard.maxY - window.maxY) < 4 else { return content }
    let overlap = max(0, window.maxY - intersection.minY)
    guard overlap > 0 else { return content }
    return max(content ?? 0, overlap + endPadding)
  }

  /// The full-screen artwork uses the expanded accessory inset even if the
  /// tab bar is minimized when the viewer opens. Omit the list's end gap.
  static func artworkInset(page: CGFloat, content: CGFloat?) -> CGFloat {
    guard let content else { return page }
    return max(page, content - endPadding)
  }

  /// With the system navigation bar hidden, a regular iPad can report only
  /// its status bar. Allow the same 44pt floating tabs and 20pt clearance
  /// as the installed tab controller, without adding them twice.
  static func pageTop(_ inset: CGFloat, window: CGFloat, regularPad: Bool) -> CGFloat {
    regularPad && inset <= window ? window + 64 : inset
  }

  init?(width: CGFloat, pageTop: CGFloat, windowTop: CGFloat, regularPad: Bool, accessibility: Bool) {
    let side = (width - 300) / 2
    let room = floor(side - 22 - 12)
    guard regularPad, !accessibility, pageTop - windowTop >= 44, room >= 4 * 44 else { return nil }
    top = windowTop
    contentTop = pageTop + 12
    titleWidth = room
  }
}

struct JamBrowseLayout: Equatable {
  let columns: Int
  let side: CGFloat
  let gap: CGFloat

  private init(width: CGFloat, columns: Int) {
    self.columns = columns
    let room = max(0, width - 44)
    let count = CGFloat(columns)
    side = max(1, floor((room - 12 * (count - 1)) / count))
    gap = columns == 1 ? 12 : max(12, (room - count * side) / (count - 1))
  }

  static func grid(width: CGFloat, view: JamLibraryView = .medium, wrap: Bool, largest: Bool = false) -> Self {
    let columns: Int
    if width >= 650 {
      let ideal: CGFloat = view == .large ? 240 : view == .small ? 135 : 180
      columns = max(3, Int(((width - 32) / (ideal * (wrap ? 4 / 3 : 1) + 12)).rounded()))
    } else {
      columns = largest ? 1 : (wrap || view == .large ? 2 : 3)
    }
    return .init(width: width, columns: columns)
  }

  static func recent(width: CGFloat, wrap: Bool) -> Self {
    let fit = wrap ? 2 : max(3, Int(floor((width - 32) / 132)))
    // Fit all eight on one row if each still has room for its title.
    let columns = (width - 44 - 7 * 12) / 8 >= 100 && !wrap ? 8 : fit
    return .init(width: width, columns: columns)
  }

  var recentLimit: Int { columns <= 4 ? 2 * columns : columns }

  /// regularLayout.ts and SongList.ios.tsx fill a short list down each
  /// column before starting the next, with at least three rows of space.
  static func songColumns(width: CGFloat, count: Int, accessibility: Bool) -> [Range<Int>] {
    guard count > 0 else { return [] }
    guard width >= 700, !accessibility, count >= 4 else { return [0..<count] }
    let fit = max(1, Int((width - 44) / 400))
    let rows = max(3, (count + fit - 1) / fit)
    let columns = min(fit, (count + rows - 1) / rows)
    let length = (count + columns - 1) / columns
    return stride(from: 0, to: count, by: length).map { $0..<min(count, $0 + length) }
  }

  /// Match useArtworkSources and artworkUrl on both 2x and 3x screens,
  /// including the smaller tiles inside playlist and mix covers.
  static func artworkSize(_ points: CGFloat, scale: CGFloat) -> Int {
    artSizes.first { CGFloat($0) >= points * scale } ?? 1200
  }

  static func rail(width: CGFloat, base: CGFloat = 131, accessibility: Bool) -> CGFloat {
    if accessibility { return max(base, floor((width - 44) * 0.72)) }
    guard width >= 700 else { return base }
    return grid(width: width, wrap: false).side
  }

  static func cards(width: CGFloat, count: Int, accessibility: Bool) -> Self {
    if accessibility { return .init(width: width, columns: 1) }
    let fit = width < 700 ? 2 : max(2, Int(floor((width - 32) / 312)))
    let columns = count <= 0 ? fit : max(2, Int(ceil(Double(count) / ceil(Double(count) / Double(fit)))))
    return .init(width: width, columns: columns)
  }

  /// Keep a fling's worth of rows ready in either direction, like songListItems.ts.
  static func window(_ range: [Int]?, count: Int) -> Range<Int> {
    let first = max(0, min(count, range?.first ?? 0) - 75)
    let end = min(count, max(0, min(count, range?.last ?? 24)) + 76)
    return first..<max(first, end)
  }
}

/// A native list section has a single row kind. Group only adjacent results
/// of one kind, keeping lyric and credit notes next to the right song.
enum JamSearchRun: Equatable {
  case songs([TrackSummary])
  case collections([LibraryItem])
  case note(String)

  static func group(_ results: [JamResult]) -> [Self] {
    var output: [Self] = []
    var songs: [TrackSummary] = []
    var collections: [LibraryItem] = []
    func flush() {
      if !songs.isEmpty { output.append(.songs(songs)) }
      if !collections.isEmpty { output.append(.collections(collections)) }
      songs = []
      collections = []
    }
    for result in results {
      switch result {
      case .track(let track, let note):
        if !collections.isEmpty { flush() }
        songs.append(track)
        if let note, !note.isEmpty {
          flush()
          output.append(.note(note))
        }
      case .artist(let artist):
        if !songs.isEmpty { flush() }
        collections.append(.artist(artist, playedAt: nil, pinned: false))
      case .album(let album):
        if !songs.isEmpty { flush() }
        collections.append(.album(album, playedAt: nil, pinned: false))
      case .collection(let item):
        if !songs.isEmpty { flush() }
        collections.append(item)
      }
    }
    flush()
    return output
  }
}

/// Keep local-only scopes out of the server's narrower search contract.
enum JamSearchScope: Hashable {
  case catalog(JamScope)
  case playlists
  case mixes

  var label: String {
    switch self {
    case .catalog(let scope): scope.label
    case .playlists: "Playlists"
    case .mixes: "Mixes"
    }
  }

  func usesLibrary(for text: String) -> Bool {
    guard JamSearchKey.active(text) else { return false }
    switch self {
    case .catalog(.all): return JamSearchKey.active(JamSearchKey.normalized(text))
    case .playlists, .mixes: return !JamSearchKey.normalized(text).isEmpty
    default: return false
    }
  }
}

/// A session-local index of just the shared playlists and mixes. The host
/// controls the visible Library, so use its revision to invalidate the index.
struct JamSearchLibrary {
  private struct Entry {
    let index: Int
    let scope: JamSearchScope
    let keys: [(key: JamSearchKey, weight: Double)]
  }

  let revision: Int
  let items: [LibraryItem]
  private let names: [Entry]

  init(revision: Int, items: [LibraryItem]) {
    self.revision = revision
    self.items = items
    // Fold each title once per revision, outside the typing and scrolling path.
    names = items.enumerated().compactMap { index, item -> Entry? in
      switch item {
      case .playlist(let list, _, _):
        return Entry(index: index, scope: .playlists, keys: [(JamSearchKey(list.name), 1.0)])
      case .liked:
        return Entry(index: index, scope: .playlists, keys: [(JamSearchKey("Liked Songs"), 1.0)])
      case .mix(let mix, _, _):
        var keys: [(key: JamSearchKey, weight: Double)] = []
        var seen = Set<String>()
        for (text, weight) in [(mix.coverName, 1.0), (mix.name, 1.0), (mix.description, 0.85)] {
          let key = JamSearchKey(text)
          if !key.key.isEmpty, seen.insert(key.key).inserted { keys.append((key, weight)) }
        }
        return keys.isEmpty ? nil : Entry(index: index, scope: .mixes, keys: keys)
      default:
        return nil
      }
    }
  }

  /// One representative album per artist, in the host's most recent order.
  static func representatives(_ rows: [LibraryItem]) -> [AlbumSummary] {
    var seen = Set<String>()
    var albums: [AlbumSummary] = []
    for item in rows {
      guard case .album(let album, _, _) = item, let artist = album.artists.first, seen.insert(artist.id).inserted else { continue }
      albums.append(album)
      if albums.count == 6 { break }
    }
    return albums
  }

  func matches(_ term: String, scope: JamSearchScope) -> [JamResult] {
    scored(term, scope: scope, pending: false).map(\.item)
  }

  func scored(_ term: String, scope: JamSearchScope, pending: Bool) -> [(item: JamResult, score: Double)] {
    guard scope.usesLibrary(for: term) else { return [] }
    let query = JamSearchKey(term)
    let hits = names.compactMap { entry -> (index: Int, score: Double)? in
      guard scope == .catalog(.all) || scope == entry.scope else { return nil }
      let score = entry.keys.reduce(0.0) { best, candidate in
        max(best, candidate.key.score(for: query, pending: pending) * candidate.weight)
      }
      return score > 0 ? (entry.index, score) : nil
    }.sorted { $0.score > $1.score }
    // Match searchMusic's mixed page. A dedicated scope can show every
    // shared hit, without loading the entire Library into Everything.
    var playlists = JamQuery.mixedLimit
    var mixes = 8
    return hits.compactMap { hit in
      let item = items[hit.index]
      if scope == .catalog(.all) {
        if case .mix = item {
          guard mixes > 0 else { return nil }
          mixes -= 1
        } else {
          guard playlists > 0 else { return nil }
          playlists -= 1
        }
      }
      return (.collection(item), hit.score)
    }
  }

  static func load(_ api: JamAPI, revision: Int) async throws -> Self {
    async let lists = JamLibraryPages<LibraryItem>().loaded(revision: revision, pageCount: .max) { cursor in
      try await api.library(.playlists, sort: .recent, cursor: cursor)
    }
    async let mixes = JamLibraryPages<LibraryItem>().loaded(revision: revision, pageCount: .max) { cursor in
      try await api.library(.mixes, sort: .recent, cursor: cursor)
    }
    return try await Self(revision: revision, items: lists.rows + mixes.rows)
  }
}

/// Match collectionCover and AlbumMetadata.titleFitsBeside for the first
/// frame of every album, playlist and mix, including the loading preview.
struct JamCollectionLayout {
  let width: CGFloat
  let centered: Bool
  var wide: Bool { width >= 700 && !centered }
  var gap: CGFloat { wide ? 28 : 16 }
  // PageChrome's centered artwork adds its own 8 pt margin to the header.
  var coverTop: CGFloat { centered ? 12 + 8 : 18 }
  var titleSize: CGFloat { centered ? 28 : wide ? 34 : 24 }
  var titleLine: CGFloat { centered ? 34 : wide ? 41 : 29 }
  var artistSize: CGFloat { centered ? 20 : wide ? 22 : 18 }
  var artistLine: CGFloat { centered ? 25 : wide ? 28 : 23 }
  var factsGap: CGFloat { centered ? 6 : wide ? 10 : 8 }
  var side: CGFloat {
    if centered { return min(238, floor(width * 0.60)) }
    if wide { return min(360, max(240, (width * 0.25).rounded())) }
    return min(220, max(0, floor((width - 44) * 0.46)))
  }

  func fitsBeside(_ title: String, artist: String?, explicit: Bool = false, fontScale: CGFloat) -> Bool {
    let column = width - 44 - side - gap
    guard !centered, column > 0 else { return false }
    let scale = min(1.3, fontScale)
    func lines(_ count: Int, _ points: CGFloat, _ weight: CGFloat) -> CGFloat {
      ceil(CGFloat(count) / max(1, floor(column / (points * scale * weight))))
    }
    let titleLines = lines(title.utf16.count + (explicit ? 3 : 0), titleSize, 0.56)
    let artistLines = min(2, lines(artist?.utf16.count ?? 0, artistSize, 0.52))
    let height = titleLines * titleLine + artistLines * artistLine + (wide ? 44 : 40)
    return titleLines <= 4 && height * scale + 8 <= side
  }
}

/// A pushed page shares the top row with iPad's tabs if both sides fit.
/// The list still starts at the window edge, with its first item below the
/// buttons. The same measurements lay out the instant preview and live page.
struct JamPageLayout: Equatable {
  static let buttonSide: CGFloat = 44
  static let buttonInset: CGFloat = 22
  private let width: CGFloat
  let top: CGFloat
  let buttons: CGFloat
  let header: CGFloat
  let reveal: [Double]

  init(width: CGFloat, pageTop: CGFloat, windowTop: CGFloat, tablet: Bool,
       bannerHeight: CGFloat? = nil, grid: Bool = false) {
    self.width = width
    top = pageTop
    let besideTabs = tablet && pageTop - windowTop >= 44 && (width - 300) / 2 >= 22 + 88
    buttons = besideTabs ? windowTop : pageTop + 8
    let gap: CGFloat = grid ? (besideTabs ? 12 : 52) : (besideTabs ? 0 : 44)
    header = bannerHeight == nil ? pageTop + gap : 0
    let from = bannerHeight.map { max(0, $0 - pageTop - 44) } ?? gap
    reveal = [Double(from), Double(from) + (grid ? 12 : 20)]
  }

  /// In the page's coordinates, independent of the list's current offset.
  func backButtonFrame(rightToLeft: Bool) -> CGRect {
    let leading = rightToLeft ? width - Self.buttonInset - Self.buttonSide : Self.buttonInset
    return CGRect(x: leading, y: buttons, width: Self.buttonSide, height: Self.buttonSide)
  }

  static func banner(width: CGFloat, height: CGFloat) -> CGFloat {
    (width >= 700 ? max(480, min(width * 0.5625, height * 0.62)) : min(width * 1.12, 480)).rounded()
  }

  /// Match the phone's AppleZoomTarget. A square cover aligns directly,
  /// while a banner aligns with the centered crop shown in its tile.
  static func zoomAlignment(artwork: CGRect, source: CGSize) -> CGRect? {
    guard !artwork.isEmpty, source.width > 0, source.height > 0 else { return nil }
    let ratio = source.width / source.height
    let width = min(artwork.width, artwork.height * ratio)
    let height = min(artwork.height, artwork.width / ratio)
    return CGRect(x: artwork.midX - width / 2, y: artwork.midY - height / 2, width: width, height: height)
  }
}
