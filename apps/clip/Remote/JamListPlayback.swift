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

  let cursor: String?
  let list: List

  func needsMore(_ selection: JamSelection, from index: Int) -> Bool {
    selection.tracks.count - index < (selection.windowed ? JamSelection.songWindow : commandTrackLimit)
  }

  func load(_ selection: JamSelection, from index: Int = 0, enqueue: Bool = false, api: JamAPI) async throws -> JamSelection {
    try await load(selection, from: index, enqueue: enqueue) { cursor in
      switch list {
      case .library(let sort): try await api.songs(liked: false, sort: sort, cursor: cursor, limit: 200)
      case .liked: try await api.songs(liked: true, cursor: cursor, limit: 200)
      case .artistLikes(let id): try await api.artistLikes(id, cursor: cursor)
      }
    }
  }

  func load(_ selection: JamSelection, from index: Int = 0, enqueue: Bool = false,
            fetch: (String?) async throws -> Page<TrackSummary>) async throws -> JamSelection {
    // A queue edit is all or nothing. Count playable songs, keeping the first
    // one over the limit so the client can reject an oversized addition.
    let end = enqueue ? commandTrackLimit + 1 : index + (selection.windowed ? JamSelection.songWindow : commandTrackLimit)
    var songs = enqueue ? Array(selection.tracks.lazy.filter(\.playableInJam).prefix(end)) : selection.tracks
    var seen = Set(songs.map(\.id))
    var next = cursor
    var cursors = Set<String>()
    while songs.count < end {
      try Task.checkCancellation()
      if let next, !cursors.insert(next).inserted { throw URLError(.cannotParseResponse) }
      let page = try await fetch(next)
      try Task.checkCancellation()
      for song in page.items where (!enqueue || song.playableInJam) && seen.insert(song.id).inserted {
        songs.append(song)
        if songs.count == end { break }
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

  private var loads: [Request: Task<Void, Never>] = [:]

  func cancelPlayback() {
    for key in loads.keys where key.startsPlayback { loads.removeValue(forKey: key)?.cancel() }
  }

  func cancelAll() {
    for task in loads.values { task.cancel() }
    loads.removeAll()
  }

  @discardableResult
  func start(_ key: Request, load: @escaping @MainActor () async throws -> JamSelection,
             completion: @escaping @MainActor (Result<JamSelection, Error>) -> Void) -> Task<Void, Never> {
    if let current = loads[key] { return current }
    if key.startsPlayback { cancelPlayback() }
    let task = Task { [weak self] in
      guard !Task.isCancelled else { return }
      let result: Result<JamSelection, Error>
      do { result = .success(try await load()) }
      catch { result = .failure(error) }
      guard let self, !Task.isCancelled else { return }
      self.loads[key] = nil
      completion(result)
    }
    loads[key] = task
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
