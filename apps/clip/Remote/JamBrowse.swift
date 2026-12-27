import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

struct JamHomeShelves: Decodable, Sendable {
  let playlists: [JamPlaylist]
  let mixes: [MixSummary]
  let recent: [AlbumSummary]
}

enum JamSimilarSeed: Hashable, Sendable {
  case track(String), album(String), artist(String)

  // Refer to the public seed. The server never creates a persistent mix.
  var context: PlaybackContext {
    PlaybackContext(type: .other, id: "\(kind):\(id)", title: "Similar Songs")
  }

  var kind: String {
    switch self {
    case .track: "track"
    case .album: "album"
    case .artist: "artist"
    }
  }

  var id: String {
    switch self {
    case .track(let id), .album(let id), .artist(let id): id
    }
  }
}

struct JamGenre: Codable, Hashable, Identifiable, Sendable {
  let name: String
  let albumCount: Int
  var id: String { name }
}

enum JamBrowseLink {
  /// A biography is supplied by the catalog. Only show a browser for an
  /// ordinary secure web address, never an app scheme or a credential URL.
  static func source(_ raw: String?) -> URL? {
    guard let raw, let url = URL(string: raw), url.scheme?.lowercased() == "https",
          url.host()?.isEmpty == false, url.user == nil, url.password == nil else { return nil }
    return url
  }
}

/// Only the two lists already visible above Now Playing may affect a guest's
/// ranking. Count a recording once per play across albums, with the newest
/// appearance breaking a tie and providing the cover.
extension JamSnapshot {
  var mostListened: [JamTrackKey] {
    let (history, previous) = behind
    let plays = (history + previous).filter(\.isPlayable).map(JamTrackKey.init)
    return Self.rank(plays)
  }

  static func rank(_ plays: [JamTrackKey]) -> [JamTrackKey] {
    var count = [String: Int]()
    var tracks = [JamTrackKey]()
    for play in plays.reversed() {
      if count[play.id] == nil { tracks.append(play) }
      count[play.id, default: 0] += 1
    }
    return tracks.sorted { count[$0.id, default: 0] > count[$1.id, default: 0] }
  }
}

extension JamLibraryCategory {
  var itemKind: String? {
    switch self {
    case .albums: "album"
    case .artists: "artist"
    case .playlists: "playlist"
    case .mixes: "mix"
    case .items, .tracks: nil
    }
  }
}

/// The same optional credits that older guest servers returned with the track.
/// Audio rows are present only for the file the host's speaker is playing.
struct JamTrackDetails: Codable, Hashable, Sendable {
  let id: String
  var credits: [JamTrackCredit]?
  var works: [JamTrackWork]?
  var audioSections: [JamAudioSection]?
}

typealias JamTrackCredit = TrackCredit

enum JamTrackSheet: Identifiable {
  case info
  case credits(TrackSummary)

  var id: String {
    switch self {
    case .info: "info"
    case .credits(let track): "credits:\(track.id)"
    }
  }
}

struct JamTrackWork: Codable, Hashable, Sendable {
  let title: String
  var movementName: String?
  var movementNumber: Int?
  var movementTotal: Int?
}

struct JamAudioSection: Codable, Hashable, Sendable {
  let title: String
  let rows: [JamAudioRow]
}

struct JamAudioRow: Codable, Hashable, Sendable {
  let label: String
  let value: String
}
