import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// The same song can appear in several albums. A heart follows its recording,
/// while albums, artists and mixes each have their own namespace.
struct JamSave: Sendable, Hashable {
  let type: LikeEntityType
  let id: String
  let liked: Bool
  var key: String { "\(type.rawValue):\(id)" }

  static func track(_ track: TrackSummary) -> Self {
    Self(type: .track, id: track.id, liked: track.liked)
  }

  static func album(_ album: AlbumSummary) -> Self {
    Self(type: .album, id: album.id, liked: album.liked == true)
  }

  static func artist(_ artist: ArtistSummary) -> Self {
    Self(type: .artist, id: artist.id, liked: artist.liked == true)
  }

  static func mix(_ mix: MixSummary) -> Self {
    Self(type: .mix, id: mix.id, liked: mix.liked)
  }
}

/// Guest playlist routes send a single editing decision, without the owner's
/// identity or collaboration settings. Only the detail includes the songs.
struct JamPlaylist: Codable, Sendable, Identifiable {
  let id: String
  let name: String
  let artworks: [Artwork]
  let trackCount: Int
  let durationMs: Int
  let editable: Bool
  var items: [PlaylistItem]?

  var summary: PlaylistSummary {
    PlaylistSummary(id: id, name: name, trackCount: trackCount, durationMs: durationMs, artworks: artworks)
  }
}

struct JamPlaylistTrack: Encodable, Sendable {
  let trackId: String
  let albumId: String?

  init(_ track: TrackSummary) {
    trackId = track.id
    albumId = track.album?.id
  }
}

/// An empty selection opens New Playlist directly from the Library's plus.
struct JamPlaylistPicker: Identifiable {
  let id = UUID()
  let tracks: [TrackSummary]
  var album: AlbumSummary?
  var newName: String?

  /// "Save as Playlist" immediately snapshots the mix under its existing
  /// name. Ordinary New Playlist actions still ask for a name first.
  var snapshot: Bool { newName != nil && !tracks.isEmpty && !suggestedName.isEmpty }

  var suggestedName: String {
    Self.name(newName ?? album?.title ?? tracks.first?.title ?? "")
  }

  /// The server limits names in UTF-16 units. Keep whole characters when a
  /// song title is longer than the name allowed in the alert.
  static func name(_ text: String) -> String {
    var result = ""
    var left = 120
    for character in text.trimmingCharacters(in: .whitespacesAndNewlines) {
      left -= character.utf16.count
      guard left >= 0 else { break }
      result.append(character)
    }
    return result
  }
}

/// Compare recordings, including copies on different releases, just as the
/// server does. A Skip request preserves the order of the remaining songs.
struct JamPlaylistDuplicates {
  let title: String
  let message: String
  let remaining: [TrackSummary]

  init?(_ tracks: [TrackSummary], in playlist: JamPlaylist) {
    let present = Set((playlist.items ?? []).map(\.track.id))
    remaining = tracks.filter { !present.contains($0.id) }
    let count = tracks.count - remaining.count
    guard count > 0 else { return nil }
    title = "Already in “\(playlist.name)”"
    if tracks.count == 1 {
      message = "Add “\(tracks[0].title)” again?"
    } else if remaining.isEmpty {
      message = "All \(tracks.count) songs are already in this playlist. Add them again?"
    } else {
      message = "\(count) of these \(tracks.count) songs \(count == 1 ? "is" : "are") already in this playlist. "
        + "Skip adds only the other \(plural(remaining.count, "song"))."
    }
  }
}

struct JamPlaylistMove: Encodable, Sendable {
  struct Anchor: Encodable, Sendable {
    let itemId: String
    let side: String
  }

  let itemId: String
  let toIndex: Int
  let anchor: Anchor
}

/// A playlist may contain two copies of the same song. Stage edits by playlist
/// item ID, so Cancel never writes to the host and a stale drop is harmless.
struct JamPlaylistDraft {
  private let original: [String]
  private(set) var rows: [PlaylistItem]
  private(set) var moves = [JamPlaylistMove]()

  init(_ items: [PlaylistItem]) {
    original = items.map(\.itemId)
    rows = items
  }

  /// Preview the host's mosaic without saving a move. The server takes the
  /// first four distinct albums with artwork. A single cover may be custom.
  func preview(_ playlist: PlaylistSummary) -> PlaylistSummary {
    guard !moves.isEmpty, playlist.artworks.count > 1 else { return playlist }
    var albums = Set<String>()
    var covers = [Artwork]()
    for row in rows {
      guard let album = row.track.album, let art = album.artwork, albums.insert(album.id).inserted else { continue }
      covers.append(art)
      if covers.count == 4 { break }
    }
    guard covers.count == playlist.artworks.count else { return playlist }
    var preview = playlist
    preview.artworks = covers
    return preview
  }

  mutating func move(_ item: String, after: String?) {
    guard let from = rows.firstIndex(where: { $0.itemId == item }), after != item else { return }
    var to = 0
    if let after {
      guard let neighbor = rows.firstIndex(where: { $0.itemId == after }) else { return }
      to = neighbor < from ? neighbor + 1 : neighbor
    }
    guard from != to else { return }
    let moved = rows.remove(at: from)
    rows.insert(moved, at: to)
    let anchor = JamPlaylistMove.Anchor(itemId: after ?? rows[1].itemId, side: after == nil ? "before" : "after")
    moves.append(.init(itemId: item, toIndex: to, anchor: anchor))
    if rows.map(\.itemId) == original { moves.removeAll() }
  }
}

enum JamLibraryCategory: String, CaseIterable, Sendable {
  case items, playlists, mixes, albums, artists, tracks

  var sorts: [JamLibrarySort] {
    switch self {
    case .items: [.played, .recent, .title, .artist, .year]
    case .albums: [.recent, .title, .artist, .year]
    case .tracks: [.recent, .title, .artist]
    case .artists, .playlists, .mixes: []
    }
  }

  func sorts(filtered: Bool) -> [JamLibrarySort] {
    filtered && (self == .albums || self == .artists) ? JamLibraryCategory.items.sorts : sorts
  }
}

enum JamLibrarySort: String, Sendable {
  case played, recent, title, artist, year
}

/// One letter filters the loaded rows immediately. With two, the host can
/// also find music beyond the last page, ranked within the shared Library.
struct JamLibraryQuery: Equatable {
  let text: String
  private let terms: [Substring]
  var empty: Bool { terms.isEmpty }
  var ranked: Bool { text.unicodeScalars.count >= 2 }

  init(_ input: String) {
    text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    terms = Self.key(text).split(whereSeparator: \.isWhitespace)
  }

  private static func key(_ text: String) -> String {
    text.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: .current)
  }

  func matches(_ fields: String...) -> Bool {
    guard !empty else { return true }
    let value = Self.key(fields.joined(separator: " "))
    return terms.allSatisfy { value.contains($0) }
  }

  func songs(_ tracks: [TrackSummary]) -> [TrackSummary] {
    empty ? tracks : tracks.filter { matches($0.title, $0.artistCredit, $0.album?.title ?? "") }
  }

  func collections(_ items: [LibraryItem], sort: JamLibrarySort = .recent) -> [LibraryItem] {
    empty ? items : items.filter { matches($0.jamTitle, $0.jamSubtitle(sort: sort)) }
  }
}

struct JamLibraryResults {
  var items: [LibraryItem]
  var songs: [TrackSummary]
  var capped = false
  var empty: Bool { items.isEmpty && songs.isEmpty }

  init(items: [LibraryItem] = [], songs: [TrackSummary] = []) {
    self.items = items
    self.songs = songs
  }

  func selection(query: JamLibraryQuery, supportsLibraryFilters: Bool) -> JamSelection {
    // Older hosts reject the Songs context on the guest command route.
    let context: PlaybackContext = supportsLibraryFilters ? .jamSongs : .init(type: .other)
    return JamSelection(tracks: songs, context: context, windowed: query.empty)
  }

  init(_ matches: SearchResults, category: JamLibraryCategory, lists: [LibraryItem]) {
    items = category == .items ? lists : []
    songs = category == .items || category == .tracks ? matches.tracks : []
    if category == .items || category == .albums {
      items += matches.albums.map { .album($0, playedAt: nil, pinned: false) }
      capped = matches.albums.count >= 50
    }
    if category == .items || category == .artists {
      items += matches.artists.map { .artist($0, playedAt: nil, pinned: false) }
      capped = capped || matches.artists.count >= 50
    }
    capped = capped || songs.count >= 50
  }
}

extension LibraryItem {
  var jamTitle: String {
    switch self {
    case .album(let album, _, _): album.title
    case .artist(let artist, _, _): artist.name
    case .playlist(let list, _, _): list.name
    case .mix(let mix, _, _): mix.coverName
    case .liked: "Liked Songs"
    }
  }

  var jamByline: String {
    switch self {
    case .album(let album, _, _): album.artistCredit
    case .artist: "Artist"
    case .playlist, .liked: "Playlist"
    case .mix(let mix, _, _): mix.description.isEmpty ? "Mix" : mix.description
    }
  }

  func jamSubtitle(sort: JamLibrarySort) -> String {
    if sort == .year, case .album(let album, _, _) = self, let year = album.year {
      return "\(album.artistCredit) · \(year)"
    }
    return jamByline
  }
}

/// Keep a scrolled list in place while another participant edits it. Cursors
/// belong to one library version. Refresh all visible pages before replacing
/// the old rows and ignore repeats at a page boundary.
struct JamLibraryPages<Row: Identifiable & Codable & Sendable>: Sendable where Row.ID: Sendable {
  private(set) var rows: [Row] = []
  private(set) var cursor: String?
  private(set) var count = 0
  private(set) var revision: Int?
  // Keep the ID index with the cursor. Scrolling one page further shouldn't
  // have to read every previously loaded song to rebuild it.
  private var seen = Set<Row.ID>()

  func loaded(revision: Int, pageCount: Int, fetch: (String?) async throws -> Page<Row>) async throws -> Self {
    var result = self.revision == revision ? self : Self()
    while result.count < pageCount, result.count == 0 || result.cursor != nil {
      try Task.checkCancellation()
      let next = try await fetch(result.cursor)
      try Task.checkCancellation()
      for row in next.items where result.seen.insert(row.id).inserted { result.rows.append(row) }
      result.count += 1
      result.revision = revision
      result.cursor = next.nextCursor == result.cursor ? nil : next.nextCursor
    }
    return result
  }
}
