import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// The same song can appear in several albums. A heart follows its recording,
/// while albums, artists and mixes each have their own namespace.
struct JamSave: Sendable, Hashable {
  let type: LikeEntityType
  let id: String
  let title: String
  let liked: Bool
  var key: String { "\(type.rawValue):\(id)" }

  /// Name both the item and whose library the heart affects. Use the
  /// optimistic state shown by the icon, even before the next refresh.
  func heartLabel(liked: Bool, editable: Bool, library: String) -> String {
    if editable {
      let object = title.isEmpty ? "" : " \(title)"
      return liked ? "Remove\(object) from \(library)" : "Save\(object) to \(library)"
    }
    let state = liked ? "Saved in \(library)" : "Not saved in \(library)"
    return title.isEmpty ? state : "\(title), \(state)"
  }

  func heartFailure(saving: Bool, library: String) -> String {
    let object = title.isEmpty ? "that" : "“\(title)”"
    return saving ? "Couldn’t save \(object) to \(library). Try again." : "Couldn’t remove \(object) from \(library). Try again."
  }

  static func track(_ track: TrackSummary) -> Self {
    Self(type: .track, id: track.id, title: track.title, liked: track.liked)
  }

  static func album(_ album: AlbumSummary) -> Self {
    Self(type: .album, id: album.id, title: album.title, liked: album.liked == true)
  }

  static func artist(_ artist: ArtistSummary) -> Self {
    Self(type: .artist, id: artist.id, title: artist.name, liked: artist.liked == true)
  }

  static func mix(_ mix: MixSummary) -> Self {
    Self(type: .mix, id: mix.id, title: mix.coverName, liked: mix.liked)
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

struct JamPlaylistAddResult: Decodable, Sendable {
  let ok: Bool
  /// Guests on older hosts receive just the acknowledgement.
  let skipped: Bool?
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

  /// Brand-new playlists keep every requested song, including intentional
  /// compilation or album duplicates.
  static let skipDuplicatesOnNewPlaylist = false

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

/// Guest-facing feedback and lifecycle rules for creating playlists and adding songs.
enum JamPlaylistFeedback {
  /// Momentary disconnects keep open playlist drafts alive with offline feedback.
  /// Only session end or switching the shared Library to View Only dismisses.
  static func shouldKeepOpen(ended: Bool, allowLibraryEdits: Bool?) -> Bool {
    !ended && allowLibraryEdits == true
  }

  static func createFailure(_ error: Error?) -> String {
    switch (error as? JamFailure)?.code {
    case "too_many_playlists": "This library has reached its playlist limit."
    case "rate_limited": "Too many requests. Try again in a moment."
    default: "Check your connection and try again."
    }
  }

  static func addFailure(_ error: Error?, playlist: String? = nil, trackCount: Int? = nil) -> String {
    switch (error as? JamFailure)?.code {
    case "playlist_full":
      return playlist.map { "“\($0)” is full and can’t hold more songs." } ?? "This playlist is full and can’t hold more songs."
    case "too_many_playlists":
      return "This library has reached its playlist limit."
    case "rate_limited":
      return "Too many requests. Try again in a moment."
    case "playlist_not_found":
      return playlist.map { "“\($0)” is no longer available." } ?? "This playlist is no longer available."
    default:
      if let playlist { return "Couldn’t add to “\(playlist)”. Try again." }
      if let trackCount { return "Couldn’t add \(trackCount == 1 ? "the song" : "the songs") to it. Try again." }
      return "Couldn’t add to the playlist. Try again."
    }
  }

  static func skippedDuplicates(playlists: [String]) -> String? {
    switch playlists.count {
    case 0: return nil
    case 1: return "Songs already in “\(playlists[0])” were skipped."
    default:
      let quoted = playlists.map { "“\($0)”" }
      let list = quoted.dropLast().joined(separator: ", ") + " and " + quoted.last!
      return "Songs already in \(list) were skipped."
    }
  }
}

/// Compare recordings, including copies on different releases, just as the
/// server does. A Skip request preserves the order of the remaining songs.
struct JamPlaylistDuplicates {
  let title: String
  let message: String
  let requested: [TrackSummary]
  let remaining: [TrackSummary]

  init?(_ tracks: [TrackSummary], in playlist: JamPlaylist) {
    let present = Set((playlist.items ?? []).map(\.track.id))
    self.init(tracks, name: playlist.name, remaining: tracks.filter { !present.contains($0.id) })
  }

  /// Another listener added the last song while the question was open.
  /// "Add Anyway" now refers only to that song, even after skipping most of an album.
  init?(_ tracks: [TrackSummary], after result: JamPlaylistAddResult, name: String) {
    guard result.skipped == true, tracks.count == 1 else { return nil }
    self.init(tracks, name: name, remaining: [])
  }

  private init?(_ tracks: [TrackSummary], name: String, remaining: [TrackSummary]) {
    let count = tracks.count - remaining.count
    guard count > 0 else { return nil }
    requested = tracks
    self.remaining = remaining
    title = "Already in “\(name)”"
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

extension LibraryItem {
  /// On the first page Library.tsx puts the host's pins first, followed by
  /// Liked Songs and the playlists in last-edited order. Later pages use
  /// the same ID index as every other Library feed to skip repeated pins.
  static func playlistRows(_ playlists: [PlaylistSummary], first: Bool, pins: [LibraryItem]) -> [LibraryItem] {
    let rows = playlists.map { LibraryItem.playlist($0, playedAt: nil, pinned: false) }
    guard first else { return rows }
    var seen = Set(pins.map(\.id))
    return pins + ([LibraryItem.liked(playedAt: nil, pinned: false)] + rows).filter { seen.insert($0.id).inserted }
  }
}

enum JamLibrarySort: String, Sendable {
  case played, recent, title, artist, year
}

/// The phone keeps recent search answers for a minute and Library pages for
/// 30 seconds. Keep a small set in the owning view, scoped to this guest and
/// revision, so backspacing or revisiting a sort needn't wait on the host.
struct JamBrowseCache<Key: Equatable, Value> {
  private struct Entry {
    let key: Key
    let value: Value
    let expiry: ContinuousClock.Instant
  }

  private let lifetime: Duration
  private var revision: Int?
  private var entries: [Entry] = []

  init(lifetime: Duration = .seconds(60)) {
    self.lifetime = lifetime
  }

  func value(for key: Key, revision: Int, now: ContinuousClock.Instant = .now) -> Value? {
    guard self.revision == revision else { return nil }
    return entries.first { $0.key == key && $0.expiry > now }?.value
  }

  mutating func store(_ value: Value, for key: Key, revision: Int, now: ContinuousClock.Instant = .now) {
    if self.revision != revision {
      self.revision = revision
      entries.removeAll()
    }
    entries.removeAll { $0.key == key || $0.expiry <= now }
    if entries.count == 6 { entries.removeFirst() }
    entries.append(Entry(key: key, value: value, expiry: now + lifetime))
  }
}

/// A list snapshot needs every row ID. Drawing a cover or resolving a menu
/// only needs the nearby ones. An ID keeps its first source index even when
/// two successive pages or two batches of search results overlap.
struct JamCollectionOrder {
  private(set) var keys: [String] = []
  private(set) var positions: [String: Int] = [:]

  init(_ items: [LibraryItem], section: String) {
    keys.reserveCapacity(items.count)
    positions.reserveCapacity(items.count)
    for (index, item) in items.enumerated() {
      let key = "\(section)|\(item.id)"
      guard positions[key] == nil else { continue }
      positions[key] = index
      keys.append(key)
    }
  }

  /// Match nearBrowseRows in native/browseList.ts. The initial window
  /// covers 100 tiles, and scrolling keeps 75 tiles or 25 rows on each side.
  static func window(_ range: [Int]?, rows: Int, columns: Int) -> Range<Int> {
    let columns = max(1, columns)
    let initial = (100 + columns - 1) / columns
    guard let first = range?.first, let last = range?.last, first < rows else { return 0..<min(rows, initial) }
    let ahead = max(25, (75 + columns - 1) / columns)
    let start = max(0, first - ahead)
    return start..<max(start, min(rows, last + ahead + 1))
  }
}

extension JamHomeShelves {
  /// Keep the on-deck albums in place, then fill empty spaces from entries
  /// this room already shares in the queue. Never ask for account history.
  static func compactEntries(current: QueueEntry?, next: [QueueEntry], queue: SessionQueue?, limit: Int) -> [QueueEntry] {
    var rows = [QueueEntry]()
    var seen = Set<String>()
    func add(_ entry: QueueEntry) {
      let key = entry.albumId.map { "album:\($0)" } ?? "song:\(entry.trackId)"
      if entry.isPlayable && seen.insert(key).inserted { rows.append(entry) }
    }
    guard limit > 0 else { return [] }
    if let current { add(current) }
    for entry in next {
      if rows.count == limit { return rows }
      add(entry)
    }
    guard let queue else { return rows }
    // A long queue takes no more work than its two most recent groups.
    for entry in queue.playedInCycle.suffix(30).reversed() {
      if rows.count == limit { return rows }
      add(entry)
    }
    for entry in queue.history.suffix(30).reversed() {
      if rows.count == limit { break }
      add(entry)
    }
    return rows
  }

  /// A guest or featured artist on a song needn't be an album artist.
  /// Reuse the full Home summary for the menu, VoiceOver and zoom preview.
  static func compactAlbums(_ songs: [TrackSummary], recent: [LibraryItem]) -> [LibraryItem] {
    var seen = Set<String>()
    return songs.compactMap { song in
      guard let ref = song.album, seen.insert(ref.id).inserted else { return nil }
      if let album = recent.first(where: { $0.id == "album:\(ref.id)" }) { return album }
      return .album(AlbumSummary(id: ref.id, title: ref.title, artistCredit: song.artistCredit,
                                 artists: song.artists, artwork: ref.artwork), playedAt: nil, pinned: false)
    }
  }
}

/// One letter filters the loaded rows immediately. With two searchable
/// characters, the host can also find music beyond the last page, ranked
/// within the shared Library. Punctuation-only queries like "!!!" stay on
/// local matching so the server's alphanumeric matchKey never hides them.
struct JamLibraryQuery: Equatable {
  let text: String
  private let terms: [Substring]
  var empty: Bool { terms.isEmpty }
  var ranked: Bool {
    text.unicodeScalars.count >= 2 && JamSearchKey.normalized(text).unicodeScalars.count >= 2
  }

  /// A one-letter filter still follows the list to its next page. Longer
  /// queries have a ranked answer. Playlists and mixes read their own index.
  func pagesOnScroll(in category: JamLibraryCategory) -> Bool {
    empty || (!ranked && category != .playlists && category != .mixes)
  }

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

  /// Match collectionLabel.ts and the visible pin before the subtitle.
  func jamLabel(subtitle: String) -> String {
    [jamTitle, pinned ? "Pinned" : "", subtitle].filter { !$0.isEmpty }.joined(separator: ", ")
  }

  func jamSubtitle(sort: JamLibrarySort) -> String {
    if sort == .year, case .album(let album, _, _) = self, let year = album.year {
      return "\(album.artistCredit) · \(year)"
    }
    return jamByline
  }

  /// Skeleton row count for loading previews; never collapses to 0 when trackCount is 0.
  var previewSkeletonRows: Int {
    switch self {
    case .album(let album, _, _): album.trackCount > 0 ? album.trackCount : 8
    case .artist: 5
    case .playlist(let playlist, _, _): playlist.trackCount > 0 ? playlist.trackCount : 8
    case .mix(let mix, _, _): mix.trackCount > 0 ? mix.trackCount : 8
    case .liked: 8
    }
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
  private var visitedCursors = Set<String>()

  func loaded(revision: Int, pageCount: Int, fetch: (String?) async throws -> Page<Row>) async throws -> Self {
    var result = self.revision == revision ? self : Self()
    while result.count < pageCount, result.count == 0 || result.cursor != nil {
      try Task.checkCancellation()
      let current = result.cursor
      if let current { result.visitedCursors.insert(current) }
      let next = try await fetch(current)
      try Task.checkCancellation()
      for row in next.items where result.seen.insert(row.id).inserted { result.rows.append(row) }
      result.count += 1
      result.revision = revision
      if let nextCursor = next.nextCursor, !nextCursor.isEmpty, !result.visitedCursors.contains(nextCursor) {
        result.cursor = nextCursor
      } else {
        result.cursor = nil
      }
    }
    return result
  }
}
