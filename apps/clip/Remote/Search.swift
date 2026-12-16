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
    var results: [JamResult] = []
    var seen: Set<String> = []
    var more = false
    for part in parts {
      for hit in part.ranked {
        let key = "\(hit.type):\(hit.id)"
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
    items = results.sorted { (scores[$0.id] ?? 0) > (scores[$1.id] ?? 0) }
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
    if continuing, let start {
      return .continueFrom(tracks: seeds, index: start, seed: randomSeed(), context: context)
    }
    return .playTracks(tracks: seeds, startIndex: start, shuffle: shuffle, seed: randomSeed(), context: context,
                       startedFrom: start == nil ? .collection : .song)
  }
}
