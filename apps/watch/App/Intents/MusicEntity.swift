import AppIntents
import Foundation

/**
 * Something to play: an album, artist, playlist, mix, song or Liked Songs, named as the iPhone's
 * intents name it (`album:<id>`, and `liked`). Siri's suggestions are Liked Songs and the
 * library's recent items; Siri's follow-up question and Shortcuts search the server.
 */
struct MusicEntity: AppEntity {
  enum Kind: String, Sendable {
    case album, artist, playlist, mix, song, liked
  }

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Music"
  static let defaultQuery = MusicQuery()

  let id: String
  let title: String
  let subtitle: String?

  var kind: Kind? {
    if id == Self.liked.id { return .liked }
    return id.split(separator: ":", maxSplits: 1).first.flatMap { Kind(rawValue: String($0)) }
  }

  /// The server's id of the album, artist, playlist, mix or song.
  var itemId: String? {
    let parts = id.split(separator: ":", maxSplits: 1)
    return parts.count == 2 ? String(parts[1]) : nil
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(
      title: "\(title)",
      subtitle: subtitle.map { "\($0)" },
      image: .init(systemName: symbol)
    )
  }

  private var symbol: String {
    switch kind {
    case .album: "square.stack"
    case .artist: "music.mic"
    case .playlist: "music.note.list"
    case .mix: "sparkles"
    case .song: "music.note"
    case .liked: "heart.fill"
    case nil: "music.note"
    }
  }

  init(id: String, title: String, subtitle: String?) {
    self.id = id
    self.title = title
    self.subtitle = subtitle
  }

  init(_ kind: Kind, _ itemId: String, title: String, subtitle: String?) {
    self.init(id: "\(kind.rawValue):\(itemId)", title: title, subtitle: subtitle)
  }

  static let liked = MusicEntity(id: "liked", title: "Liked Songs", subtitle: "Playlist")

  init(_ album: AlbumSummary) { self.init(.album, album.id, title: album.title, subtitle: "Album · \(album.artistCredit)") }
  init(_ artist: ArtistSummary) { self.init(.artist, artist.id, title: artist.name, subtitle: "Artist") }
  init(_ playlist: PlaylistSummary) { self.init(.playlist, playlist.id, title: playlist.name, subtitle: "Playlist · \(playlist.ownerName)") }
  init(_ mix: MixSummary) { self.init(.mix, mix.id, title: mix.name, subtitle: "Mix") }
  init(_ track: TrackSummary) { self.init(.song, track.id, title: track.title, subtitle: "Song · \(track.artistCredit)") }

  init(_ item: LibraryItem) {
    switch item {
    case .album(let album, _, _): self.init(album)
    case .artist(let artist, _, _): self.init(artist)
    case .playlist(let playlist, _, _): self.init(playlist)
    case .mix(let mix, _, _): self.init(mix)
    case .liked: self = .liked
    }
  }
}

struct MusicQuery: EntityStringQuery {
  private static let lookupConcurrencyLimit = 6

  private struct AccountScope: Sendable {
    let key: String
    let generation: Int

    @MainActor init(_ app: AppModel) throws {
      try Task.checkCancellation()
      guard let key = app.account?.key else { throw SquirmyIntentError.signedOut }
      self.key = key
      generation = app.accountGeneration
    }

    @MainActor func validate(_ app: AppModel) throws {
      try Task.checkCancellation()
      guard IntentHost.app === app, app.account?.key == key, app.accountGeneration == generation
      else { throw SquirmyIntentError.signedOut }
    }
  }

  @MainActor
  func entities(for identifiers: [MusicEntity.ID]) async throws -> [MusicEntity] {
    guard let app = IntentHost.app, (try? await app.readyForIntent()) != nil else {
      try Task.checkCancellation()
      return identifiers.filter { $0 == MusicEntity.liked.id }.map { _ in .liked }
    }
    let scope = try AccountScope(app)
    let remembered = MusicMemory.recall(forAccount: scope.key)
    var missing: [String] = []
    var seenMissing = Set<String>()
    for id in identifiers where id != MusicEntity.liked.id && remembered[id] == nil {
      if seenMissing.insert(id).inserted { missing.append(id) }
    }

    var fetchedById: [String: MusicEntity] = [:]
    if !missing.isEmpty {
      await withTaskGroup(of: (String, MusicEntity?).self) { group in
        var iterator = missing.makeIterator()
        for _ in 0..<min(Self.lookupConcurrencyLimit, missing.count) {
          if let id = iterator.next() {
            group.addTask { await Self.lookUp(id, using: app, scope: scope) }
          }
        }
        for await (id, entity) in group {
          if let entity { fetchedById[id] = entity }
          if let nextId = iterator.next() {
            group.addTask { await Self.lookUp(nextId, using: app, scope: scope) }
          }
        }
      }
      try scope.validate(app)
      let newlyFetched = missing.compactMap { fetchedById[$0] }
      if !newlyFetched.isEmpty { MusicMemory.remember(newlyFetched, forAccount: scope.key) }
    }

    try scope.validate(app)
    var found: [MusicEntity] = []
    for id in identifiers {
      if id == MusicEntity.liked.id {
        found.append(.liked)
      } else if let entity = remembered[id] {
        found.append(entity)
      } else if let entity = fetchedById[id] {
        found.append(entity)
      }
    }
    return found
  }

  @MainActor
  func entities(matching string: String) async throws -> [MusicEntity] {
    let query = string.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return try await suggestedEntities() }
    let app = try IntentHost.model()
    try await app.readyForIntent()
    let scope = try AccountScope(app)
    let results = try await app.intentFetch(.search(query, limit: 4), maxAge: 60).library
    var found: [MusicEntity] = []
    if Self.matchesLikedSongs(query) { found.append(.liked) }
    let all = results.albums.map(MusicEntity.init) + results.artists.map(MusicEntity.init)
      + results.playlists.map(MusicEntity.init) + results.tracks.map(MusicEntity.init)
    // The best match first, as Search shows it.
    if let top = results.top {
      let topId = "\(top.type == "track" ? "song" : top.type):\(top.id)"
      found += all.filter { $0.id == topId }
    }
    found += all
    var seen = Set<String>()
    found = found.filter { seen.insert($0.id).inserted }
    try scope.validate(app)
    MusicMemory.remember(found, forAccount: scope.key)
    return found
  }

  /// Matches Liked Songs only for meaningful queries (at least 2 characters, prefix of "liked songs"
  /// or "songs", or containing the word "liked"), avoiding spurious matches on short substrings like "a", "s" or "ed".
  static func matchesLikedSongs(_ query: String) -> Bool {
    let normalized = query
      .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
      .split(whereSeparator: \.isWhitespace)
      .joined(separator: " ")
    guard normalized.count >= 2 else { return false }
    if "liked songs".hasPrefix(normalized) { return true }
    let words = normalized.split(separator: " ")
    if words.count == 1, "songs".hasPrefix(normalized) { return true }
    if words.contains("liked") { return true }
    return false
  }

  @MainActor
  func suggestedEntities() async throws -> [MusicEntity] {
    guard let app = IntentHost.app, (try? await app.readyForIntent()) != nil else {
      try Task.checkCancellation()
      return [.liked]
    }
    let scope = try AccountScope(app)
    let items = (try? await app.intentFetch(.libraryItems(sort: .played, limit: 12), maxAge: 3600).items) ?? []
    var suggested = items.map(MusicEntity.init)
    if !suggested.contains(where: { $0.id == MusicEntity.liked.id }) { suggested.insert(.liked, at: 0) }
    try scope.validate(app)
    MusicMemory.remember(suggested, forAccount: scope.key)
    return suggested
  }

  /// A saved shortcut's item this watch never saw: its name from the server.
  @MainActor
  private static func lookUp(_ id: String, using app: AppModel, scope: AccountScope) async -> (String, MusicEntity?) {
    guard (try? scope.validate(app)) != nil else { return (id, nil) }
    let probe = MusicEntity(id: id, title: "", subtitle: nil)
    guard let kind = probe.kind, let itemId = probe.itemId else { return (id, nil) }
    let entity: MusicEntity? = switch kind {
    case .album: (try? await app.intentFetch(.album(itemId), maxAge: 86_400)).map { MusicEntity(.album, $0.id, title: $0.title, subtitle: "Album · \($0.artistCredit)") }
    case .artist: (try? await app.intentFetch(.artist(itemId), maxAge: 86_400)).map { MusicEntity(.artist, $0.id, title: $0.name, subtitle: "Artist") }
    case .playlist: (try? await app.intentFetch(.playlist(itemId), maxAge: 86_400)).map { MusicEntity($0.summary) }
    case .mix: (try? await app.intentFetch(.mix(itemId), maxAge: 86_400)).map { MusicEntity($0.summary) }
    case .song: (try? await app.intentFetch(.track(itemId), maxAge: 86_400)).map { MusicEntity($0) }
    case .liked: .liked
    }
    return (id, entity)
  }
}

/// Items found or suggested lately, scoped to the signed-in account so a saved shortcut still
/// names what it plays without leaking items across accounts.
enum MusicMemory {
  private static let key = "intents.music"
  private static let limit = 200

  @MainActor
  static func recall(forAccount accountKey: String) -> [String: MusicEntity] {
    let saved = storedItems(for: accountKey)
    var entities: [String: MusicEntity] = [:]
    for item in saved {
      guard let id = item["id"], let title = item["title"] else { continue }
      entities[id] = MusicEntity(id: id, title: title, subtitle: item["subtitle"])
    }
    return entities
  }

  @MainActor
  static func remember(_ entities: [MusicEntity], forAccount accountKey: String) {
    guard !entities.isEmpty else { return }
    let fresh = Set(entities.map(\.id))
    let saved = storedItems(for: accountKey)
    let kept = saved.filter { !fresh.contains($0["id"] ?? "") }
    let new = entities.map { entity -> [String: String] in
      var item = ["id": entity.id, "title": entity.title]
      item["subtitle"] = entity.subtitle
      return item
    }
    let payload: [String: Any] = [
      "accountKey": accountKey,
      "items": Array((new + kept).prefix(limit)),
    ]
    UserDefaults.standard.set(payload, forKey: key)
  }

  static func clear() {
    UserDefaults.standard.removeObject(forKey: key)
  }

  private static func storedItems(for accountKey: String) -> [[String: String]] {
    guard let stored = UserDefaults.standard.dictionary(forKey: key),
          stored["accountKey"] as? String == accountKey,
          let items = stored["items"] as? [[String: String]]
    else { return [] }
    return items
  }
}
