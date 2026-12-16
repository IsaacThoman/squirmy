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

  var id: String {
    switch self {
    case .track(let song, _): "track:\(song.id)"
    case .album(let album): "album:\(album.id)"
    case .artist(let artist): "artist:\(artist.id)"
    }
  }

  /// Match the playable-result weighting in client-core's mergeSearch.
  var relevanceWeight: Double {
    switch self {
    case .track(let song, _): song.playableInJam ? 1 : 0.7
    case .album(let album): album.availability == .none ? 0.7 : 1
    case .artist: 1
    }
  }
}

/// These hearts belong to this open remote. They never reach a user's library,
/// survive a new guest client, or influence the host's recommendations.
struct JamLikes {
  private(set) var items: [JamResult] = []

  func contains(_ item: JamResult) -> Bool { items.contains { $0.id == item.id } }

  mutating func toggle(_ item: JamResult) {
    if let index = items.firstIndex(where: { $0.id == item.id }) {
      items.remove(at: index)
    } else {
      items.insert(item, at: 0)
    }
  }

  var songs: [TrackSummary] {
    items.compactMap {
      if case .track(let song, _) = $0 { return song }
      return nil
    }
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

  var seeds: [QueueSeed] {
    tracks.lazy.filter(\.playableInJam).prefix(commandTrackLimit).map(QueueSeed.init(track:))
  }

  func play(_ index: Int? = nil, shuffle: Bool = false, continuing: Bool = false) -> SessionCommand? {
    let seeds = seeds
    guard !seeds.isEmpty else { return nil }
    var start: Int?
    if let index {
      guard tracks.indices.contains(index), tracks[index].playableInJam else { return nil }
      let selected = tracks.prefix(index).filter(\.playableInJam).count
      guard seeds.indices.contains(selected) else { return nil }
      start = selected
    }
    // A local list has no server identity. Do not label the host's queue
    // as their own Liked Songs or send the guest's browsing context.
    if continuing, let start, context.type != .liked {
      return .continueFrom(tracks: seeds, index: start, seed: randomSeed(), context: context)
    }
    return .playTracks(tracks: seeds, startIndex: start, shuffle: shuffle, seed: randomSeed(),
                       context: context.type == .liked ? nil : context,
                       startedFrom: start == nil ? .collection : .song)
  }
}
