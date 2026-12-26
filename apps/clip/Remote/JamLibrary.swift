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
  var newName: String?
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
}

enum JamLibrarySort: String, Sendable {
  case played, recent, title, artist, year
}

/// Keep a scrolled list in place while another participant edits it. Cursors
/// belong to one library version. Refresh all visible pages before replacing
/// the old rows and ignore repeats at a page boundary.
struct JamLibraryPages<Row: Identifiable & Codable & Sendable>: Sendable {
  private(set) var rows: [Row] = []
  private(set) var cursor: String?
  private(set) var count = 0
  private(set) var revision: Int?

  func loaded(revision: Int, pageCount: Int, fetch: (String?) async throws -> Page<Row>) async throws -> Self {
    var result = self.revision == revision ? self : Self()
    var seen = Set(result.rows.map(\.id))
    while result.count < pageCount, result.count == 0 || result.cursor != nil {
      try Task.checkCancellation()
      let next = try await fetch(result.cursor)
      try Task.checkCancellation()
      result.rows.append(contentsOf: next.items.filter { seen.insert($0.id).inserted })
      result.count += 1
      result.revision = revision
      result.cursor = next.nextCursor == result.cursor ? nil : next.nextCursor
    }
    return result
  }
}
