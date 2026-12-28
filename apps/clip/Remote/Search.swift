import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

extension JamGenre {
  /// The same six tiles, in the same order, as useGenres in the phone app.
  static func searchLanding(_ genres: [JamGenre]) -> [JamGenre] {
    Array(genres.sorted { lhs, rhs in
      if lhs.albumCount != rhs.albumCount { return lhs.albumCount > rhs.albumCount }
      return lhs.name.localizedCompare(rhs.name) == .orderedAscending
    }.prefix(6))
  }
}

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

/// The phone checks the raw, trimmed input before leaving the landing page.
/// Its local index then compares normalized names, as in client-core/search.ts.
struct JamSearchKey {
  let key: String
  private let bare: String
  private let compact: String

  static func active(_ text: String) -> Bool { text.unicodeScalars.count >= 2 }

  static func normalized(_ text: String) -> String {
    var result = ""
    for scalar in text.decomposedStringWithCompatibilityMapping.unicodeScalars {
      if CharacterSet.nonBaseCharacters.contains(scalar) || scalar == "'" || scalar == "’" || scalar == "`" { continue }
      if CharacterSet.alphanumerics.contains(scalar) {
        result.unicodeScalars.append(scalar)
      } else {
        if !result.isEmpty, result.last != " " { result.append(" ") }
        if scalar == "&" { result.append("and ") }
      }
    }
    if result.last == " " { result.removeLast() }
    return result.lowercased()
  }

  init(_ text: String) {
    let key = Self.normalized(text)
    self.key = key
    let article = ["the ", "an ", "a "].first { key.hasPrefix($0) }
    bare = article.map { String(key.dropFirst($0.count)) } ?? key
    compact = key.replacingOccurrences(of: " ", with: "")
  }

  /// client-core's playlistScore, on the same 0…1 scale as ranked songs.
  /// The Clip only has collections locally. A later word alone must wait
  /// for competing songs and albums before it takes a permanent first slot.
  func score(for query: Self, pending: Bool) -> Double {
    guard !query.key.isEmpty, !key.isEmpty else { return 0 }
    let match: Double
    if key == query.key { match = 1 }
    else if bare == query.bare || compact == query.compact { match = 0.97 }
    else if key.hasPrefix(query.key + " ") { match = 0.8 }
    else if key.hasPrefix(query.key) || bare.hasPrefix(query.bare) { match = 0.7 }
    else if !pending, key.contains(" " + query.key) { match = 0.6 }
    else { return 0 }
    return match * 0.775
  }
}

enum JamResult: Identifiable, Sendable, Hashable {
  case track(TrackSummary, String? = nil)
  case album(AlbumSummary)
  case artist(ArtistSummary)
  /// Playlists and saved mixes come from the shared Library, not the catalog.
  case collection(LibraryItem)

  init(opening item: LibraryItem) {
    switch item {
    case .artist(let artist, _, _): self = .artist(artist)
    case .album(let album, _, _): self = .album(album)
    default: self = .collection(item)
    }
  }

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

  /// The server and provider can return different IDs for one release
  /// or recording. Keep the library's copy, as mergeSearch.append does.
  var searchIdentity: String? {
    let key = JamSearchKey.normalized
    switch self {
    case .album(let album):
      return "album|\(key(album.title))|\(key(album.artistCredit))|\(album.type.rawValue)|\(album.year.map(String.init) ?? "")"
    case .track(let track, _):
      let duration = Int((Double(track.durationMs) / 5000).rounded())
      return "track|\(key(track.title))|\(key(track.artistCredit))|\(key(track.album?.title ?? ""))|\(duration)"
    case .artist, .collection: return nil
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
  let scores: [String: Double]
  let status: CatalogStatus
  /// Count before deduplication. A whole page can overlap the preceding one.
  let pageCount: Int
  static let pageSize = 25
  var hasMore: Bool { pageCount >= Self.pageSize }

  init(from decoder: Decoder) throws {
    let response = try SearchResponse(from: decoder)
    let rows = try decoder.container(keyedBy: Keys.self).nestedContainer(keyedBy: Keys.self, forKey: .library)
    let parts = [response.library, response.catalog].compactMap { $0 }
    var scores: [String: Double] = [:]
    var order: [String: Int] = [:]
    var results: [JamResult] = []
    var seen: Set<String> = []
    var identities: Set<String> = []
    var count = 0
    for part in parts {
      for hit in part.ranked {
        let key = "\(hit.type):\(hit.id)"
        if order[key] == nil { order[key] = order.count }
        scores[key] = max(scores[key] ?? 0, hit.score)
      }
      let rows = part.tracks.map { JamResult.track($0) } + part.albums.map(JamResult.album) + part.artists.map(JamResult.artist)
      for row in rows where !seen.contains(row.id) {
        if let identity = row.searchIdentity, !identities.insert(identity).inserted { continue }
        seen.insert(row.id)
        results.append(row)
      }
      count = max(count, part.tracks.count, part.albums.count, part.artists.count)
    }
    for key in [Keys.lyrics, .credits] {
      let matches = try rows.decodeIfPresent([Match].self, forKey: key) ?? []
      count = max(count, matches.count)
      for match in matches {
        let detail = match.snippet ?? match.matched?.map { "\($0.role.capitalized) · \($0.artist.name)" }.joined(separator: " / ")
        let item = JamResult.track(match.track, detail)
        if seen.insert(item.id).inserted { results.append(item) }
      }
    }
    for item in results where item.relevanceWeight != 1 {
      scores[item.id]? *= item.relevanceWeight
    }
    self.scores = scores
    items = results.sorted { lhs, rhs in
      let a = scores[lhs.id] ?? 0
      let b = scores[rhs.id] ?? 0
      return a == b ? (order[lhs.id] ?? Int.max) < (order[rhs.id] ?? Int.max) : a > b
    }
    pageCount = count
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

  static let mixedLimit = 20
  var limit: Int { scope == .all ? Self.mixedLimit : 30 }
}

/// Keep what the guest has already seen under their finger. Use the new
/// version of each row, dropping anything no longer in the response.
private func progressiveOrder(_ rows: [JamResult], after previous: ArraySlice<JamResult>, pending: Bool) -> [JamResult] {
  let count = pending ? max(5, previous.count) : rows.count
  guard !previous.isEmpty else { return pending ? Array(rows.prefix(count)) : rows }
  var fresh = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  let known = previous.compactMap { fresh.removeValue(forKey: $0.id) }
  return known + rows.lazy.filter { fresh[$0.id] != nil }.prefix(max(0, count - known.count))
}

/// A mixed search shows the best of each kind. A single kind keeps paging.
/// A pending catalog locks the first five hits in place, as progressiveOrder
/// does on the phone, even when the final ranking comes back in another order.
struct JamSearchPage {
  enum Failure { case search, catalog, more }

  let query: JamQuery
  let revision: Int
  var items: [JamResult] = []
  private(set) var scores: [String: Double] = [:]
  var failure: Failure?
  private(set) var offset = 0
  private(set) var next: Int?
  private var start = 0

  init(query: JamQuery, revision: Int) {
    self.query = query
    self.revision = revision
  }

  private mutating func begin(at offset: Int) {
    if offset != self.offset {
      start = items.count
      self.offset = offset
    }
  }

  mutating func failed(at offset: Int) {
    begin(at: offset)
    failure = offset > 0 ? .more : (items.isEmpty ? .search : .catalog)
    next = nil
  }

  mutating func received(_ answer: JamResults, at offset: Int) {
    begin(at: offset)
    if query.scope == .all { scores = answer.scores }
    let prior = items.prefix(start)
    var seen = Set(prior.map(\.id))
    let page = answer.items.filter { seen.insert($0.id).inserted }
    items = Array(prior) + progressiveOrder(page, after: items.dropFirst(start), pending: answer.status == .pending)
    failure = answer.status == .failed ? .catalog : nil
    let candidate = offset + query.limit
    next = query.scope != .all && answer.status != .pending && answer.pageCount >= query.limit && candidate <= 450
      ? candidate : nil
  }
}

/// Which results can fill in between keystrokes. A change from Everything
/// lends only rows of the requested kind. A library edit must never revive
/// a playlist that the host has just stopped sharing.
struct JamSearchPreview: Equatable {
  let text: String
  let scope: JamSearchScope
  let items: [JamResult]
  let revision: Int
  var filter = JamFilter()

  /// Shared playlists and mixes can answer before the catalog. Both use
  /// one fast batch so that neither can displace a result already in view.
  static func mixed(_ catalog: [JamResult], scores: [String: Double], library: JamSearchLibrary?, previous: Self?,
                    query: String, revision: Int, pending: Bool) -> [JamResult] {
    guard let library, library.revision == revision else { return catalog }
    let collections = library.scored(query, scope: .catalog(.all), pending: pending)
    guard !collections.isEmpty else { return catalog }
    let current = previous?.scope == .catalog(.all) && previous?.text == query && previous?.revision == revision
      && previous?.filter.collectionOnly == false
    let shown = current ? previous?.items ?? [] : []
    // Older hosts may omit ranking. Keep their catalog order ahead of local
    // matches. Credit-only results on ranked hosts follow the scored rows.
    let ranked = catalog.map { (item: $0, score: scores[$0.id] ?? (scores.isEmpty ? 1 : 0)) }
    let rows = (ranked + collections).sorted { $0.score > $1.score }.map(\.item)
    return progressiveOrder(rows, after: shown[...], pending: pending)
  }

  func rows(for query: String, scope next: JamSearchScope, revision: Int,
            filter: JamFilter = JamFilter(), shared: Bool = true) -> [JamResult] {
    guard filter == self.filter, JamSearchKey.active(query) else { return [] }
    let includeCollections = shared && next.usesLibrary(for: query) && (next != .catalog(.all) || !filter.collectionOnly)
    let current = items.filter { !$0.isCollection || (includeCollections && (revision == self.revision || !$0.needsSummary)) }
    if scope == next { return current }
    guard scope == .catalog(.all) else { return [] }
    let left = JamSearchKey.normalized(text), right = JamSearchKey.normalized(query)
    guard !left.isEmpty, !right.isEmpty, left.hasPrefix(right) || right.hasPrefix(left) else { return [] }
    return current.filter { item in
      switch (item, next) {
      case (.track, .catalog(.track)), (.album, .catalog(.album)), (.artist, .catalog(.artist)),
           (.collection(.playlist), .playlists), (.collection(.liked), .playlists), (.collection(.mix), .mixes): true
      default: false
      }
    }
  }
}

extension PlaybackContext {
  /// The installed Library names this one list explicitly. Up Next also
  /// uses .other to render rows, but has no playback context of its own.
  static let jamSongs = PlaybackContext(type: .other, title: "Songs")

  var isJamList: Bool {
    if self == .jamSongs { return true }
    guard type == .other, title == "Similar Songs", let pieces = id?.split(separator: ":", maxSplits: 1),
          pieces.count == 2, ["album", "track", "artist"].contains(String(pieces[0])) else { return false }
    return UUID(uuidString: String(pieces[1])) != nil
  }
}

/// Picking a song uses the row's index, not just its recording id. A release can
/// contain the same recording twice. Preserve that order when skipping gray rows.
struct JamSelection {
  let tracks: [TrackSummary]
  let context: PlaybackContext
  /// Library → Songs uses usePlayAll's bounded window. A filtered list
  /// already contains exactly the songs that should play.
  static let songWindow = 300
  var windowed = false

  private var playbackContext: PlaybackContext? {
    context.type != .other || context.isJamList ? context : nil
  }

  /// A tap on the current recording in Search restarts its existing queue.
  /// Shared Library lists (.playlist, .mix, .liked) rely on the server snapshot
  /// and `JamPrediction` preserving their context so `isOther` recognizes them.
  func isOtherList(than current: PlaybackContext?) -> Bool {
    return context.type != .search && PlaybackContext.isOther(playbackContext, than: current)
  }

  /// Search rows can be adjacent for layout, but the server should receive
  /// only the chosen recording. All other lists keep their full selection.
  func playRow(_ index: Int, continuing: Bool = false) -> SessionCommand? {
    guard tracks.indices.contains(index) else { return nil }
    if context.type == .search {
      return JamSelection(tracks: [tracks[index]], context: context).play(0)
    }
    if windowed {
      guard tracks[index].playableInJam else { return nil }
      var playableAhead = 0
      var end = index
      while end < tracks.count && playableAhead < Self.songWindow {
        if tracks[end].playableInJam { playableAhead += 1 }
        end += 1
      }
      if end < tracks.count {
        return JamSelection(tracks: Array(tracks.prefix(end)), context: context).play(index, continuing: continuing)
      }
    }
    return play(index, continuing: continuing)
  }

  var seeds: [QueueSeed] {
    // Let the sender reject an oversized queue edit instead of silently truncating it.
    tracks.lazy.filter(\.playableInJam).prefix(commandTrackLimit + 1).map(QueueSeed.init(track:))
  }

  func play(_ index: Int? = nil, shuffle: Bool? = nil, continuing: Bool = false) -> SessionCommand? {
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
    if continuing, let start, let context = playbackContext {
      return .continueFrom(tracks: seeds, index: start, seed: randomSeed(), context: context)
    }
    return .playTracks(tracks: seeds, startIndex: start, shuffle: shuffle, seed: randomSeed(),
                       context: playbackContext,
                       startedFrom: start == nil ? .collection : .song)
  }
}
