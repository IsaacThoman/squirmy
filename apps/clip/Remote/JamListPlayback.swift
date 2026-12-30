import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// usePlayAll starts at the tapped row even when the next page hasn't scrolled
/// into view. Only unfiltered, paginated songs need another request.
struct JamSongPages: Sendable {
  enum List: Hashable, Sendable {
    case library(JamLibrarySort)
    case liked
    case artistLikes(String)
  }

  /// Playable lookahead fetched ahead of a tapped row so large lists like Liked
  /// Songs start promptly without walking up to 25 sequential pages first.
  static let rowWindow = JamSelection.songWindow
  /// Caps sequential page fetches on a row tap so long runs of unavailable
  /// tracks cannot stall playback indefinitely.
  static let maxRowPages = 10

  let cursor: String?
  let list: List

  func needsMore(_ selection: JamSelection, from index: Int) -> Bool {
    let start = max(0, index)
    var playable = 0
    if start < selection.tracks.count {
      for track in selection.tracks[start...] where track.playableInJam {
        playable += 1
        if playable >= Self.rowWindow { return false }
      }
    }
    return true
  }

  func load(_ selection: JamSelection, from index: Int? = nil, enqueue: Bool = false, api: JamAPI) async throws -> JamSelection {
    try await load(selection, from: index, enqueue: enqueue) { cursor in
      switch list {
      case .library(let sort): try await api.songs(liked: false, sort: sort, cursor: cursor, limit: 200)
      case .liked: try await api.songs(liked: true, cursor: cursor, limit: 200)
      case .artistLikes(let id): try await api.artistLikes(id, cursor: cursor)
      }
    }
  }

  func load(_ selection: JamSelection, from index: Int? = nil, enqueue: Bool = false,
            fetch: (String?) async throws -> Page<TrackSummary>) async throws -> JamSelection {
    // A queue edit is all or nothing. Count playable songs, keeping the first
    // one over the limit so the client can reject an oversized addition.
    let target: Int
    if enqueue {
      target = commandTrackLimit + 1
    } else if index != nil || selection.windowed {
      target = Self.rowWindow
    } else {
      target = commandTrackLimit
    }
    var songs: [TrackSummary]
    var playableCount: Int
    var seen: Set<String>
    if enqueue {
      songs = Array(selection.tracks.lazy.filter(\.playableInJam).prefix(target))
      playableCount = songs.count
      seen = Set(songs.map(\.id))
    } else {
      // Preserve loaded rows up to `index` so row-index playback keeps targeting
      // the tapped song, while counting only playable tracks toward the window.
      songs = selection.tracks
      seen = Set(songs.map(\.id))
      let start = max(0, index ?? 0)
      playableCount = start < songs.count ? songs[start...].lazy.filter(\.playableInJam).count : 0
    }
    let pageLimit = (!enqueue && index != nil) ? Self.maxRowPages : nil
    var pages = 0
    var next = cursor
    var cursors = Set<String>()
    while playableCount < target {
      if let pageLimit, pages >= pageLimit { break }
      try Task.checkCancellation()
      if let next, !cursors.insert(next).inserted { throw URLError(.cannotParseResponse) }
      let page = try await fetch(next)
      pages += 1
      try Task.checkCancellation()
      for song in page.items where seen.insert(song.id).inserted {
        guard song.playableInJam else { continue }
        songs.append(song)
        playableCount += 1
        if playableCount == target { break }
      }
      next = page.nextCursor
      if next == nil { break }
    }
    return JamSelection(tracks: songs, context: selection.context, windowed: selection.windowed)
  }
}

/// A slow collection load must not take playback back from a newer tap.
/// Queue and playlist additions are independent of transport choices.
@MainActor
final class JamListPlayback {
  enum Request: Hashable {
    case row(JamSongPages.List, JamTrackKey, index: Int, continuing: Bool)
    case collection(String, shuffle: Bool)
    case enqueue(String, EnqueuePlacement)
    case playlist(String)

    var startsPlayback: Bool {
      switch self {
      case .row, .collection: true
      case .enqueue, .playlist: false
      }
    }
  }

  private var loads: [Request: (token: UInt64, task: Task<Void, Never>)] = [:]
  private var nextToken: UInt64 = 0

  // One task per active load, even when several taps share it. Superseded
  // loads are already cancelled and removed from this dictionary.
  deinit {
    for entry in loads.values { entry.task.cancel() }
  }

  func cancel() {
    cancelAll()
  }

  func cancelPlayback() {
    for key in loads.keys where key.startsPlayback { loads.removeValue(forKey: key)?.task.cancel() }
  }

  func cancelAll() {
    for entry in loads.values { entry.task.cancel() }
    loads.removeAll()
  }

  @discardableResult
  func start(_ key: Request, load: @escaping @MainActor () async throws -> JamSelection,
             completion: @escaping @MainActor (Result<JamSelection, Error>) -> Void) -> Task<Void, Never> {
    if let current = loads[key] {
      if !current.task.isCancelled { return current.task }
      loads.removeValue(forKey: key)
    }
    if key.startsPlayback { cancelPlayback() }
    nextToken &+= 1
    let token = nextToken
    let task = Task { [weak self] in
      defer {
        if let self, self.loads[key]?.token == token { self.loads[key] = nil }
      }
      guard !Task.isCancelled else { return }
      let result: Result<JamSelection, Error>
      do { result = .success(try await load()) }
      catch { result = .failure(error) }
      guard let self, !Task.isCancelled, self.loads[key]?.token == token else { return }
      self.loads[key] = nil
      completion(result)
    }
    loads[key] = (token, task)
    return task
  }
}

extension JamClient {
  /// Only the row starts its list. Its menu's Play command uses replay(_:)
  /// to insert one song without changing what follows it.
  func playRow(_ selection: JamSelection, at index: Int, continuing: Bool, remaining: JamSongPages?) {
    guard connected, selection.tracks.indices.contains(index) else { return }
    let track = selection.tracks[index]
    guard track.playableInJam else { return }
    let current = live?.currentEntry(for: track.id)?.id
    func play(_ songs: JamSelection) {
      if continuing {
        // Another guest can skip while the rest of a list is loading.
        guard let current, current == live?.state.current?.id, songs.isOtherList(than: live?.state.context) else { return }
      }
      if let command = songs.playRow(index, continuing: continuing) { send(command, songs: songs.tracks) }
    }
    guard let remaining, remaining.needsMore(selection, from: index) else { return play(selection) }
    loadSelection(.row(remaining.list, JamTrackKey(track), index: index, continuing: continuing), fallback: selection,
                  load: { try await remaining.load(selection, from: index, api: $0) }, perform: play)
  }
}
