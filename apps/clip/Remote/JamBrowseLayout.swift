import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

enum JamPage: Hashable, Sendable {
  case liked
  case playlist(String)
  case mix(String)
  case album(String)
  case artist(String)
  case releases(String, ArtistSectionKey, String)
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
}

/// The installed app's tabTitleRow.ts and useFloatingNav. The title and the
/// widest Library controls must each clear the floating tabs by 12 points.
struct JamTabRow {
  let top: CGFloat
  let contentTop: CGFloat
  let titleWidth: CGFloat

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

  var usesLibrary: Bool {
    switch self {
    case .catalog(.all), .playlists, .mixes: true
    default: false
    }
  }
}

/// A session-local index of just the shared playlists and mixes. The host
/// controls the visible Library, so use its revision to invalidate the index.
struct JamSearchLibrary {
  let revision: Int
  let items: [LibraryItem]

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
    guard scope.usesLibrary, !term.isEmpty else { return [] }
    return items.compactMap { item in
      let title: String
      switch item {
      case .playlist(let list, _, _) where scope != .mixes: title = list.name
      case .liked where scope != .mixes: title = "Liked Songs"
      case .mix(let mix, _, _) where scope != .playlists: title = mix.coverName
      default: return nil
      }
      return title.localizedStandardContains(term) ? .collection(item) : nil
    }
  }

  static func load(_ api: JamAPI, revision: Int) async throws -> Self {
    let lists = try await JamLibraryPages<LibraryItem>().loaded(revision: revision, pageCount: .max) { cursor in
      try await api.library(.playlists, sort: .recent, cursor: cursor)
    }
    let mixes = try await JamLibraryPages<LibraryItem>().loaded(revision: revision, pageCount: .max) { cursor in
      try await api.library(.mixes, sort: .recent, cursor: cursor)
    }
    return Self(revision: revision, items: lists.rows + mixes.rows)
  }
}
