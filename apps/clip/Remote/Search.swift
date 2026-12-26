import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

enum JamScope: String, CaseIterable, Identifiable {
  case all, track, artist, album, lyrics, credits
  var id: String { rawValue }
  var label: String {
    switch self {
    case .all: "Everything"
    case .track: "Songs"
    case .artist: "Artists"
    case .album: "Albums"
    case .lyrics: "Lyrics"
    case .credits: "Credits"
    }
  }
}

enum JamResult: Identifiable, Sendable, Hashable {
  case track(TrackSummary, String? = nil)
  case album(AlbumSummary)
  case artist(ArtistSummary)
  /// Playlists and saved mixes come from the shared Library, not the catalog.
  case collection(LibraryItem)

  var id: String {
    switch self {
    case .track(let song, _): "track:\(song.id)"
    case .album(let album): "album:\(album.id)"
    case .artist(let artist): "artist:\(artist.id)"
    case .collection(let item): item.id
    }
  }

  var isCollection: Bool {
    if case .collection = self { return true }
    return false
  }

  var needsSummary: Bool {
    if case .collection(.liked) = self { return false }
    return isCollection
  }

  /// Match the playable-result weighting in client-core's mergeSearch.
  var relevanceWeight: Double {
    switch self {
    case .track(let song, _): song.playableInJam ? 1 : 0.7
    case .album(let album): album.availability == .none ? 0.7 : 1
    case .artist, .collection: 1
    }
  }
}

/// Search and Recently Viewed share one read of the host's collections.
/// A previous revision is never a source of live actions, even on failure.
enum JamSearchIndex {
  case pending
  case ready(JamSearchLibrary)
  case failed(revision: Int)

  func current(at revision: Int) -> JamSearchLibrary? {
    guard case .ready(let index) = self, index.revision == revision else { return nil }
    return index
  }

  func canRetry(at revision: Int) -> Bool {
    guard case .failed(let failed) = self else { return false }
    return failed == revision
  }

  /// Only use this after a successful, complete read. When a playlist or
  /// mix is missing it was deleted or is no longer shared with this guest.
  static func refreshed(_ recent: [JamResult], from index: JamSearchLibrary) -> [JamResult] {
    let ids = Set(recent.filter(\.needsSummary).map(\.id))
    guard !ids.isEmpty else { return recent }
    let summaries = Dictionary(index.items.lazy.filter { ids.contains($0.id) }.map { ($0.id, $0) },
                               uniquingKeysWith: { first, _ in first })
    return recent.compactMap { item in
      item.needsSummary ? summaries[item.id].map(JamResult.collection) : item
    }
  }

  func visible(_ recent: [JamResult], at revision: Int, shared: Bool) -> [JamResult] {
    if !shared { return recent.filter { !$0.isCollection } }
    if current(at: revision) != nil { return recent }
    // Liked Songs has no mutable collection summary.
    return recent.filter { !$0.needsSummary }
  }
}

/// Search may include provider results that have no entry in any Library
/// page. Refresh only these IDs after an edit, without repeating the search.
struct JamSearchLikes: Codable, Sendable {
  private(set) var tracks = Set<String>()
  private(set) var albums = Set<String>()
  private(set) var artists = Set<String>()

  init(_ items: ArraySlice<JamResult>) {
    for item in items {
      switch item {
      case .track(let track, _): tracks.insert(track.id)
      case .album(let album): albums.insert(album.id)
      case .artist(let artist): artists.insert(artist.id)
      case .collection: break
      }
    }
  }

  func updated(_ item: JamResult) -> JamResult {
    switch item {
    case .track(var track, let note):
      track.liked = tracks.contains(track.id)
      return .track(track, note)
    case .album(var album):
      album.liked = albums.contains(album.id)
      return .album(album)
    case .artist(var artist):
      artist.liked = artists.contains(artist.id)
      return .artist(artist)
    case .collection: return item
    }
  }

  /// The Library index may finish while the separate likes request is in
  /// flight. Merge into the latest rows so a late reply cannot undo a
  /// collection rename, restore deleted rows or revive an empty playlist.
  static func merging(_ response: [JamResult], into items: [JamResult]) -> [JamResult] {
    let catalog = Dictionary(response.lazy.filter { !$0.isCollection }.map { ($0.id, $0) },
                             uniquingKeysWith: { first, _ in first })
    return items.map { catalog[$0.id] ?? $0 }
  }
}

/// One relevance order for the server's collection and its catalog. An item may
/// appear in both rankings after the catalog returns popularity information.
struct JamResults: Decodable, Sendable {
  private struct Match: Decodable {
    struct Credit: Decodable {
      let artist: ArtistRef
      let role: String
    }
    let track: TrackSummary
    let snippet: String?
    let matched: [Credit]?
  }
  private enum Keys: CodingKey { case library, lyrics, credits }

  let items: [JamResult]
  let status: CatalogStatus
  let hasMore: Bool
  static let pageSize = 25

  init(from decoder: Decoder) throws {
    let response = try SearchResponse(from: decoder)
    let rows = try decoder.container(keyedBy: Keys.self).nestedContainer(keyedBy: Keys.self, forKey: .library)
    let parts = [response.library, response.catalog].compactMap { $0 }
    var scores: [String: Double] = [:]
    var order: [String: Int] = [:]
    var results: [JamResult] = []
    var seen: Set<String> = []
    var more = false
    for part in parts {
      for hit in part.ranked {
        let key = "\(hit.type):\(hit.id)"
        if order[key] == nil { order[key] = order.count }
        scores[key] = max(scores[key] ?? 0, hit.score)
      }
      let rows = part.tracks.map { JamResult.track($0) } + part.albums.map(JamResult.album) + part.artists.map(JamResult.artist)
      results += rows.filter { seen.insert($0.id).inserted }
      more = more || max(part.tracks.count, part.albums.count, part.artists.count) >= Self.pageSize
    }
    for key in [Keys.lyrics, .credits] {
      let matches = try rows.decodeIfPresent([Match].self, forKey: key) ?? []
      more = more || matches.count >= Self.pageSize
      for match in matches {
        let detail = match.snippet ?? match.matched?.map { "\($0.artist.name) · \($0.role.capitalized)" }.joined(separator: ", ")
        let item = JamResult.track(match.track, detail)
        if seen.insert(item.id).inserted { results.append(item) }
      }
    }
    items = results.sorted { lhs, rhs in
      let a = (scores[lhs.id] ?? 0) * lhs.relevanceWeight
      let b = (scores[rhs.id] ?? 0) * rhs.relevanceWeight
      return a == b ? (order[lhs.id] ?? Int.max) < (order[rhs.id] ?? Int.max) : a > b
    }
    hasMore = more
    status = response.catalogStatus
  }
}

struct JamFilter: Hashable, Sendable {
  var genre = ""
  var decade: Int?
  var quality: String?
  var catalog = true

  var genreValue: String? {
    let value = genre.trimmingCharacters(in: .whitespacesAndNewlines)
    return value.isEmpty ? nil : value
  }

  var collectionOnly: Bool { !catalog || genreValue != nil || decade != nil || quality != nil }
}

/// Each distinct search owns its own pages, loading task and retry state.
struct JamQuery: Hashable, Sendable {
  let text: String
  let scope: JamScope
  let filter: JamFilter
}

/// Picking a song uses the row's index, not just its recording id. A release can
/// contain the same recording twice. Preserve that order when skipping gray rows.
struct JamSelection {
  let tracks: [TrackSummary]
  let context: PlaybackContext

  /// Library Songs and Search do not represent a collection. A tap on
  /// the current recording there restarts it in its existing queue.
  func isOtherList(than current: PlaybackContext?) -> Bool {
    switch context.type {
    case .search, .other: false
    default: PlaybackContext.isOther(context, than: current)
    }
  }

  /// Search rows can be adjacent for layout, but the server should receive
  /// only the chosen recording. All other lists keep their full selection.
  func playRow(_ index: Int, continuing: Bool = false) -> SessionCommand? {
    guard tracks.indices.contains(index) else { return nil }
    if context.type == .search {
      return JamSelection(tracks: [tracks[index]], context: context).play(0)
    }
    return play(index, continuing: continuing)
  }

  var seeds: [QueueSeed] {
    tracks.lazy.filter(\.playableInJam).prefix(commandTrackLimit).map(QueueSeed.init(track:))
  }

  func play(_ index: Int? = nil, shuffle: Bool = false, continuing: Bool = false) -> SessionCommand? {
    let playable = tracks.filter(\.playableInJam)
    guard !playable.isEmpty else { return nil }
    var start: Int?
    var offset = 0
    if let index {
      guard tracks.indices.contains(index), tracks[index].playableInJam else { return nil }
      let selected = tracks.prefix(index).filter(\.playableInJam).count
      // A playlist can hold twice the size of a playback command. Keep the
      // tapped row and as many following songs as will fit, even near its end.
      offset = min(selected, max(0, playable.count - commandTrackLimit))
      start = selected - offset
    }
    let seeds = playable.dropFirst(offset).prefix(commandTrackLimit).map(QueueSeed.init(track:))
    if continuing, let start, context.type != .other {
      return .continueFrom(tracks: seeds, index: start, seed: randomSeed(), context: context)
    }
    return .playTracks(tracks: seeds, startIndex: start, shuffle: shuffle, seed: randomSeed(),
                       context: context.type == .other ? nil : context,
                       startedFrom: start == nil ? .collection : .song)
  }
}
