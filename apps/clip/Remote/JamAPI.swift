import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// Direct invitations use an associated origin directly (`/jam/<token>`).
/// Bridged invitations arrive from an associated launch host (`/s/<authority>/<token>`)
/// and target a public HTTPS Squirmy server after guest confirmation.
struct JamInvitation: Equatable, Sendable {
  let origin: URL
  let token: String
  let invocationURL: URL
  let bridged: Bool
  var url: URL { origin.appending(path: "jam").appending(path: token) }
  var serverLabel: String {
    let host = origin.host() ?? origin.absoluteString
    return origin.port.map { "\(host):\($0)" } ?? host
  }

  private static let localSuffixes: Set<String> = [
    "local", "localhost", "localdomain", "internal", "lan",
    "arpa", "intranet", "corp", "home", "invalid",
  ]

  #if targetEnvironment(simulator)
  /// A local experience can exercise the same entry point without a signed
  /// associated domain. The override is absent from all device builds.
  static var simulatorURL: URL? {
    let value = ProcessInfo.processInfo.environment["_XCAppClipURL"] ?? UserDefaults.standard.string(forKey: "SquirmyClipURL")
    return value.flatMap(URL.init(string:))
  }
  #endif

  static func isValidToken(_ token: String) -> Bool {
    token.utf8.count == 32 && token.utf8.allSatisfy { byte in
      (65...90).contains(byte) || (97...122).contains(byte) || (48...57).contains(byte) || byte == 45 || byte == 95
    }
  }

  static func isPublicHostname(_ raw: String) -> Bool {
    let host = raw.lowercased()
    guard (1...253).contains(host.utf8.count) else { return false }
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    guard labels.count >= 2 else { return false }
    for label in labels {
      guard (1...63).contains(label.utf8.count),
            let first = label.utf8.first, let last = label.utf8.last,
            isASCIIAlphaNum(first), isASCIIAlphaNum(last),
            label.utf8.allSatisfy({ isASCIIAlphaNum($0) || $0 == 45 }) else { return false }
    }
    let tld = String(labels.last!)
    guard isValidTLD(tld), !localSuffixes.contains(tld) else { return false }
    return true
  }

  private static func isValidTLD(_ tld: String) -> Bool {
    if (2...63).contains(tld.utf8.count), tld.utf8.allSatisfy({ (97...122).contains($0) }) {
      return true
    }
    if tld.hasPrefix("xn--") {
      let suffix = tld.utf8.dropFirst(4)
      return (1...59).contains(suffix.count) && suffix.allSatisfy(isASCIIAlphaNum)
    }
    return false
  }

  private static func isASCIIAlphaNum(_ byte: UInt8) -> Bool {
    (97...122).contains(byte) || (48...57).contains(byte)
  }

  static func parseTargetOrigin(_ raw: String) -> (origin: URL, authority: String)? {
    let normalized = raw.replacingOccurrences(of: "%3A", with: ":")
      .replacingOccurrences(of: "%3a", with: ":")
    guard !normalized.isEmpty, normalized.utf8.allSatisfy({ byte in
      (65...90).contains(byte) || (97...122).contains(byte) || (48...57).contains(byte)
        || byte == 45 || byte == 46 || byte == 58
    }) else { return nil }
    let pieces = normalized.split(separator: ":", omittingEmptySubsequences: false)
    guard pieces.count == 1 || pieces.count == 2 else { return nil }
    let host = String(pieces[0]).lowercased()
    guard isPublicHostname(host) else { return nil }
    var port: Int?
    if pieces.count == 2 {
      let portText = String(pieces[1])
      guard !portText.isEmpty, portText.utf8.first != 48,
            portText.utf8.allSatisfy({ (48...57).contains($0) }),
            let value = Int(portText), (1...65535).contains(value) else { return nil }
      port = value == 443 ? nil : value
    }
    var target = URLComponents()
    target.scheme = "https"
    target.host = host
    target.port = port
    guard let origin = target.url, origin.host()?.lowercased() == host else { return nil }
    return (origin, port.map { "\(host):\($0)" } ?? host)
  }

  init?(_ url: URL?, domains: [String] = Bundle.main.object(forInfoDictionaryKey: "SquirmyClipDomains") as? [String] ?? []) {
    guard let url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          let host = parts.encodedHost?.lowercased(), parts.user == nil, parts.password == nil else { return nil }
    let associated = parts.scheme?.lowercased() == "https" && (parts.port == nil || parts.port == 443) && domains.contains(host)
    var allowedDirect = associated
    #if targetEnvironment(simulator)
    // Xcode's _XCAppClipURL can point to a developer's server on this Mac.
    if parts.scheme == "http", ["localhost", "127.0.0.1"].contains(host) { allowedDirect = true }
    #endif
    let path = parts.percentEncodedPath

    if allowedDirect, path.hasPrefix("/jam/") {
      let token = String(path.dropFirst(5).dropLast(path.hasSuffix("/") ? 1 : 0))
      guard Self.isValidToken(token) else { return nil }
      parts.path = ""
      parts.query = nil
      parts.fragment = nil
      parts.host = host
      parts.scheme = parts.scheme?.lowercased()
      if parts.port == 443, parts.scheme == "https" { parts.port = nil }
      guard let origin = parts.url else { return nil }
      self.origin = origin
      self.token = token
      self.invocationURL = origin.appending(path: "jam").appending(path: token)
      self.bridged = false
      return
    }

    if associated, path.hasPrefix("/s/") {
      let rest = path.dropFirst(3)
      let trimmed = rest.hasSuffix("/") ? rest.dropLast() : rest
      let segments = trimmed.split(separator: "/", omittingEmptySubsequences: false)
      guard segments.count == 2 else { return nil }
      let token = String(segments[1])
      guard Self.isValidToken(token),
            let target = Self.parseTargetOrigin(String(segments[0])) else { return nil }
      var canonical = URLComponents()
      canonical.scheme = "https"
      canonical.host = host
      canonical.path = "/s/\(target.authority)/\(token)"
      guard let invocationURL = canonical.url else { return nil }
      self.origin = target.origin
      self.token = token
      self.invocationURL = invocationURL
      self.bridged = true
      return
    }

    return nil
  }
}

/// SwiftUI can deliver the same activity again while its remote is open.
struct JamInvocation {
  private(set) var invitation: JamInvitation?
  private(set) var id = UUID()
  var endedID: UUID?

  mutating func open(_ next: JamInvitation) {
    // Leaving doesn't rotate the host's link. Only a live remote can reuse it.
    guard invitation != next || endedID == id else { return }
    invitation = next
    id = UUID()
  }
}

struct JamGuest: Decodable, Equatable, Sendable {
  let userId: String
  let name: String
}

struct JamStreamFormat: Decodable, Equatable, Sendable {
  let label: String
  let accessibilityLabel: String
}

struct JamSnapshot: Decodable, Equatable, Sendable {
  let version: Int
  let queueVersion: Int
  var libraryVersion: Int?
  var allowLibraryEdits: Bool?
  var supportsLibraryFilters: Bool?
  var supportsSimilarSongs: Bool?
  var serverTime: Double
  let hostName: String
  let members: [JamGuest]
  let deviceName: String?
  var deviceKind: String?
  var outputId: String?
  var streamFormat: JamStreamFormat?
  var volume: Double
  /// This guest's latest command that the session already includes.
  var appliedCommandId: String?
  var state: SessionState
  var queue: SessionQueue?

  var visibleLists: [UpcomingList] {
    state.autoplay ? UpcomingList.allCases : [.manual, .queue]
  }

  var visibleCount: Int {
    guard let queue else { return 0 }
    return visibleLists.reduce(0) { $0 + $1.entries(in: queue).count }
  }

  var canPlayQueue: Bool {
    guard let queue else { return false }
    return visibleLists.contains { $0.entries(in: queue).contains(where: \.isPlayable) }
  }

  func currentEntry(for trackID: String) -> QueueEntry? {
    guard let entry = state.current, entry.isPlayable, entry.trackId == trackID else { return nil }
    return entry
  }

  /// The songs before this one, as `queueBehind` in client-core splits them: what the context has
  /// played, and the rest above it. The session shares only songs played since it started.
  var behind: (history: [QueueEntry], previous: [QueueEntry]) {
    guard let queue else { return ([], []) }
    let previous = Array(queue.playedInCycle.suffix(30))
    let shown = Set(previous.map(\.id))
    return (queue.history.filter { !shown.contains($0.id) }, previous)
  }

  /// A repeated recording can have a different position in each section.
  /// Resolve the entry again when a menu action fires after a host update.
  func upcoming(_ id: String) -> JamUpcomingEntry? {
    guard let queue else { return nil }
    for list in visibleLists {
      let entries = list.entries(in: queue)
      if let index = entries.firstIndex(where: { $0.id == id }) {
        return JamUpcomingEntry(entry: entries[index], list: list, index: index, count: entries.count)
      }
    }
    return nil
  }
}

struct JamUpcomingEntry {
  let entry: QueueEntry
  let list: UpcomingList
  let index: Int
  let count: Int

  var canPromote: Bool { list != .manual || index > 0 }
  var canAppend: Bool { list != .manual || index + 1 < count }

  // Entry IDs are playable before the title, album and artwork load.
  func canPlay(_ summary: TrackSummary?) -> Bool {
    entry.isPlayable && summary?.playableInJam != false
  }
}

struct JamJoined: Decodable, Sendable {
  let participantId: String
  let guestToken: String
  let snapshot: JamSnapshot
}

struct JamJoin: Encodable, Sendable {
  let token: String
  let guestToken: String?
}

typealias UpcomingList = QueueMoveList

extension QueueMoveList {
  func entries(in queue: SessionQueue) -> [QueueEntry] {
    switch self {
    case .manual: queue.manual
    case .queue: queue.queue
    case .autoplayQueue: queue.autoplayQueue
    }
  }
}

enum JamEdit: Encodable, Sendable {
  case session(SessionCommand)
  /// Remote volume always applies to the active output. The guest never names a device.
  case volume(Double)

  private enum Keys: String, CodingKey { case type, value }

  func encode(to encoder: Encoder) throws {
    switch self {
    case .session(let command): try command.encode(to: encoder)
    case .volume(let value):
      var fields = encoder.container(keyedBy: Keys.self)
      try fields.encode("setVolume", forKey: .type)
      try fields.encode(value, forKey: .value)
    }
  }

  /// A later value of the same slider makes this one pointless to send.
  func replaces(_ other: JamEdit) -> Bool {
    switch (self, other) {
    case (.volume, .volume), (.session(.seek), .session(.seek)): true
    default: false
    }
  }
}

struct JamCommand: Encodable, Sendable {
  let commandId: String
  var command: JamEdit
  var ifOutputId: String?
  var ifEntryId: String?

  /// A queued scrub or volume edit may outlive the song or speaker it targeted.
  func stillApplies(to live: JamSnapshot?) -> Bool {
    if let ifOutputId, ifOutputId != live?.outputId { return false }
    if let ifEntryId, ifEntryId != live?.state.current?.id { return false }
    return true
  }
}

struct JamCommandReply: Decodable, Sendable {
  let version: Int
}

struct GuestName: Encodable, Sendable {
  let name: String
}

struct JamFailure: Error, Decodable, Equatable, Sendable, LocalizedError {
  let code: String
  let message: String
  let retryAfter: TimeInterval?

  private enum CodingKeys: String, CodingKey { case code, message }

  init(code: String, message: String, retryAfter: TimeInterval? = nil) {
    self.code = code
    self.message = message
    self.retryAfter = retryAfter
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    code = try container.decode(String.self, forKey: .code)
    message = try container.decode(String.self, forKey: .message)
    retryAfter = nil
  }

  var playlistChanged: Bool { code == "playlist_changed" || code == "playlist_item_not_found" }

  var terminal: Bool {
    ["jam_not_found", "jam_ended", "jam_expired", "jam_removed", "jam_full"].contains(code)
  }

  var title: String {
    switch code {
    case "jam_removed": "You Were Removed"
    case "jam_not_found": "Link Unavailable"
    case "jam_ended": "Session Ended"
    case "jam_expired": "Your Session Expired"
    case "jam_full": "Session Full"
    default: "Can’t Connect"
    }
  }

  var errorDescription: String? {
    switch code {
    case "jam_removed": "The host removed you from Listen Together."
    case "jam_not_found": "Ask the host for a new link or scan the current code."
    case "jam_ended": "The host ended Listen Together."
    case "jam_expired": "Scan the code again to rejoin."
    case "rate_limited": Self.rateLimitedDescription(retryAfter)
    case "nothing_playable", "not_playable": "These songs aren’t available to play."
    case "queue_full": "The queue is full. Remove a song first."
    case "device_unavailable": "Ask the host to select a playback device."
    case "output_changed": "Playback changed before that adjustment reached the host. Try again."
    case "nothing_to_undo": "That edit can no longer be undone."
    case "library_read_only": "The host switched the Library to view only."
    default: message
    }
  }

  private static func rateLimitedDescription(_ retryAfter: TimeInterval?) -> String {
    guard let retryAfter, retryAfter >= 1 else {
      return "Too many requests. Try again in a moment."
    }
    let seconds = Int(retryAfter.rounded(.up))
    return "Too many requests. Try again in \(seconds) \(seconds == 1 ? "second" : "seconds")."
  }
}

/// An isolated session for the App Clip and the installed app. Even when there's an
/// account on this device, this client can't read its cookies or follow redirects.
struct JamAPI: Sendable {
  /// Timeout for control, library, non-waiting catalog and artwork requests.
  static let requestTimeout: TimeInterval = 10
  /// Timeout for held `/session` long-polls and waiting catalog/lyrics fetches (server waits up to 15 s).
  static let longPollTimeout: TimeInterval = 25

  let invitation: JamInvitation
  var token: String?
  var supportsLibraryFilters = false
  private let session: URLSession?

  private final class DirectOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
      completionHandler(nil)
    }
  }

  static func configuration(timeout: TimeInterval = longPollTimeout) -> URLSessionConfiguration {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForRequest = timeout
    return config
  }

  /// Public covers are immutable. A small cache of compressed responses
  /// avoids a second download on the way back up a long grid, after the
  /// much larger decoded images have fallen out of memory.
  static func artworkConfiguration() -> URLSessionConfiguration {
    let config = configuration(timeout: requestTimeout)
    config.urlCache = URLCache(memoryCapacity: 4 * 1024 * 1024, diskCapacity: 0, directory: nil)
    return config
  }

  private static func waitTimeout(_ milliseconds: Int) -> TimeInterval {
    min(longPollTimeout, max(requestTimeout, Double(max(0, milliseconds)) / 1_000 + requestTimeout))
  }

  /// Parse an HTTP `Retry-After` header as non-negative integer delta-seconds.
  static func parseRetryAfter(_ response: HTTPURLResponse) -> TimeInterval? {
    guard let raw = response.value(forHTTPHeaderField: "Retry-After") else { return nil }
    return parseRetryAfter(raw)
  }

  static func parseRetryAfter(_ raw: String) -> TimeInterval? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.utf8.allSatisfy({ (48...57).contains($0) }),
          let seconds = Int(trimmed) else { return nil }
    return TimeInterval(seconds)
  }

  // Separate pools keep Play responsive on HTTP/1.1 servers even while a
  // whole screen of covers or a long-running catalog search is in flight.
  private static let controls = URLSession(configuration: configuration(), delegate: DirectOnly(), delegateQueue: nil)
  private static let catalog = URLSession(configuration: configuration(), delegate: DirectOnly(), delegateQueue: nil)
  private static let covers = URLSession(configuration: artworkConfiguration(), delegate: DirectOnly(), delegateQueue: nil)

  init(_ invitation: JamInvitation, token: String? = nil, session: URLSession? = nil) {
    self.invitation = invitation
    self.token = token
    self.session = session
  }

  func join(resume: String?) async throws -> JamJoined {
    try await post("join", JamJoin(token: invitation.token, guestToken: resume))
  }

  func snapshot(after version: Int?, queueVersion: Int?, libraryVersion: Int?) async throws -> JamSnapshot {
    try await request("/session", query: [
      "version": version.map(String.init), "queueVersion": queueVersion.map(String.init),
      "libraryVersion": libraryVersion.map(String.init),
    ], timeout: version != nil ? Self.longPollTimeout : Self.requestTimeout)
  }

  /// The version of the session that includes the command.
  func command(_ command: JamCommand) async throws -> Int {
    let reply: JamCommandReply = try await post("command", command)
    return reply.version
  }

  func name(_ name: String) async throws {
    let _: Ok = try await post("name", GuestName(name: name.trimmingCharacters(in: .whitespacesAndNewlines)))
  }

  func leave() async throws {
    let _: Ok = try await post("leave", [String: String]())
  }

  func summaries(_ entries: [JamTrackKey]) async throws -> TrackSummariesResponse {
    try await post("tracks/summaries", ["tracks": entries])
  }

  func search(_ query: String, scope: JamScope, filter: JamFilter = JamFilter(), offset: Int,
              limit: Int = JamResults.pageSize, wait: Bool = false) async throws -> JamResults {
    try await request("/search", query: [
      "q": query, "limit": String(limit), "offset": String(offset), "wait": wait ? "15000" : nil,
      "type": scope == .all ? nil : scope.rawValue,
      "genre": filter.genreValue, "decade": filter.decade.map(String.init), "quality": filter.quality,
      "catalog": filter.collectionOnly ? "false" : nil,
    ], timeout: wait ? Self.longPollTimeout : Self.requestTimeout)
  }

  func album(_ id: String, wait: Bool, maximum: Int = JamDetailWait.maximum) async throws -> AlbumDetail {
    try await request("/albums/\(identifier(id))", query: ["wait": wait ? String(maximum) : nil],
                      timeout: wait ? Self.waitTimeout(maximum) : Self.requestTimeout)
  }

  func artist(_ id: String, wait: Bool, maximum: Int = JamDetailWait.maximum) async throws -> ArtistDetail {
    try await request("/artists/\(identifier(id))", query: ["wait": wait ? String(maximum) : nil],
                      timeout: wait ? Self.waitTimeout(maximum) : Self.requestTimeout)
  }

  func releases(_ id: String, section: ArtistSectionKey, cursor: String?) async throws -> Page<AlbumSummary> {
    try await request("/artists/\(identifier(id))/releases", query: [
      "section": section.rawValue, "limit": "50", "cursor": cursor,
    ])
  }

  func trackDetails(_ id: String, albumId: String? = nil) async throws -> JamTrackDetails {
    try await request("/tracks/\(identifier(id))", query: ["albumId": try albumId.map(identifier)])
  }

  func lyrics(_ id: String, wait: Bool) async throws -> Lyrics {
    do {
      return try await request("/tracks/\(identifier(id))/lyrics", query: ["wait": wait ? "15000" : nil],
                               timeout: wait ? Self.longPollTimeout : Self.requestTimeout)
    } catch let failure as JamFailure where failure.code == "lyrics_not_found" {
      return Lyrics(trackId: id)
    }
  }

  func genres(cursor: String? = nil) async throws -> Page<JamGenre> {
    try await request("/library/genres", query: ["limit": "200", "cursor": cursor])
  }

  func homeShelves() async throws -> JamHomeShelves {
    try await request("/library/home")
  }

  func collectionAlbums(sort: JamLibrarySort, cursor: String?, limit: Int = 100) async throws -> Page<AlbumSummary> {
    try await request("/library/collection/albums", query: [
      "sort": sort.rawValue, "cursor": cursor, "limit": String(limit),
    ])
  }

  func genreCover(_ name: String) async throws -> Artwork? {
    let page: Page<AlbumSummary> = try await request("/library/albums", query: ["genre": name, "limit": "1"])
    return page.items.first?.artwork
  }

  func genreAlbums(_ name: String, cursor: String?) async throws -> Page<AlbumSummary> {
    try await request("/library/albums", query: ["genre": name, "limit": "50", "sort": "artist", "cursor": cursor])
  }

  func recommended(_ genre: String) async throws -> [AlbumSummary] {
    struct Picks: Decodable { let albums: [AlbumSummary] }
    let picks: Picks = try await request("/library/genres/recommended", query: ["genre": genre])
    return picks.albums
  }

  func artistLikes(_ id: String, cursor: String? = nil) async throws -> Page<TrackSummary> {
    try await request("/library/artists/\(identifier(id))/liked", query: ["limit": "200", "cursor": cursor])
  }

  func libraryMatches(_ text: String) async throws -> SearchResults {
    try await request("/library/search", query: ["q": text])
  }

  func collectionMatches(_ text: String) async throws -> SearchResults {
    try await request("/library/collection/search", query: ["q": text])
  }

  func library(_ category: JamLibraryCategory, sort: JamLibrarySort, cursor: String?) async throws -> Page<LibraryItem> {
    if supportsLibraryFilters, let kind = category.itemKind, category != .playlists || sort == .played {
      // Slice the same sorted, pinned list as All before the server cuts its page.
      return try await request("/library/items", query: [
        "limit": "100", "cursor": cursor, "sort": sort.rawValue,
        "kind": kind,
      ])
    }
    let query = ["limit": "100", "cursor": cursor, "sort": category.sorts.contains(sort) ? sort.rawValue : nil]
    let path = "/library/\(category.rawValue)"
    switch category {
    case .items:
      return try await request(path, query: query)
    case .albums:
      let page: Page<AlbumSummary> = try await request(path, query: query)
      return Page(items: page.items.map { .album($0, playedAt: nil, pinned: false) }, nextCursor: page.nextCursor)
    case .artists:
      let page: Page<ArtistSummary> = try await request(path, query: query)
      return Page(items: page.items.map { .artist($0, playedAt: nil, pinned: false) }, nextCursor: page.nextCursor)
    case .playlists:
      // /items orders playlists by creation. Only the dedicated playlist
      // endpoint follows edits. Fetch the pins alongside its first page.
      async let fetched = playlists(cursor: cursor)
      var pins = [LibraryItem]()
      if supportsLibraryFilters, cursor == nil {
        let index: Page<LibraryItem> = try await request("/library/items", query: [
          "kind": "playlist", "sort": "recent", "limit": "50", // LIBRARY_PIN_LIMIT
        ])
        pins = index.items.filter(\.pinned)
      }
      let page = try await fetched
      return Page(items: LibraryItem.playlistRows(page.items.map(\.summary), first: cursor == nil, pins: pins),
                  nextCursor: page.nextCursor)
    case .mixes:
      let page: Page<MixSummary> = try await request(path, query: query)
      return Page(items: page.items.map { .mix($0, playedAt: nil, pinned: false) }, nextCursor: page.nextCursor)
    case .tracks:
      throw URLError(.badURL) // Songs are a list of tracks, not collection tiles.
    }
  }

  func songs(liked: Bool, sort: JamLibrarySort = .recent, cursor: String?, limit: Int = 100) async throws -> Page<TrackSummary> {
    try await request(liked ? "/library/liked" : "/library/tracks", query: [
      "limit": String(limit), "cursor": cursor, "sort": liked ? nil : sort.rawValue,
    ])
  }

  /// The toolbar's Play and Shuffle apply to the list, even if the guest has
  /// only scrolled through its first page.
  func likedSelection(enqueue: Bool = false) async throws -> JamSelection {
    try await JamSongPages(cursor: nil, list: .liked).load(JamSelection(tracks: [], context: .liked), enqueue: enqueue, api: self)
  }

  func refreshedLikes(_ items: [JamResult]) async throws -> [JamResult] {
    var updated = [JamResult]()
    for start in stride(from: 0, to: items.count, by: 500) {
      let slice = items[start..<min(start + 500, items.count)]
      let liked: JamSearchLikes = try await post("library/likes", JamSearchLikes(slice))
      updated += slice.map(liked.updated)
    }
    return updated
  }

  func playlists(cursor: String?) async throws -> Page<JamPlaylist> {
    try await request("/library/playlists", query: ["limit": "100", "cursor": cursor])
  }

  func playlist(_ id: String) async throws -> JamPlaylist {
    try await request("/library/playlists/\(identifier(id))")
  }

  func similar(_ seed: JamSimilarSeed) async throws -> MixDetail {
    try await request("/library/similar/\(seed.kind)/\(identifier(seed.id))")
  }

  func mix(_ id: String) async throws -> MixDetail {
    try await request("/library/mixes/\(identifier(id))")
  }

  func like(_ item: JamSave, liked: Bool) async throws {
    let _: Ok = try await request("/library/likes/\(item.type.rawValue)/\(identifier(item.id))", method: liked ? "PUT" : "DELETE")
  }

  func pin(_ item: LibraryItem, pinned: Bool) async throws {
    let target = item.pinTarget
    let _: Ok = try await request("/library/pins/\(target.kind.rawValue)/\(identifier(target.id))", method: pinned ? "PUT" : "DELETE")
  }

  func createPlaylist(name: String) async throws -> JamPlaylist {
    try await post("library/playlists", ["name": name.trimmingCharacters(in: .whitespacesAndNewlines)])
  }

  func add(_ tracks: [TrackSummary], to playlist: String, skipDuplicates: Bool = false) async throws -> JamPlaylistAddResult {
    struct Items: Encodable, Sendable {
      let tracks: [JamPlaylistTrack]
      let skipDuplicates: Bool?
    }
    let items = Items(tracks: tracks.map(JamPlaylistTrack.init), skipDuplicates: skipDuplicates ? true : nil)
    return try await post("library/playlists/\(identifier(playlist))/items", items)
  }

  func remove(_ item: String, from playlist: String) async throws {
    let _: Ok = try await request("/library/playlists/\(identifier(playlist))/items/\(identifier(item))", method: "DELETE")
  }

  func move(_ edit: JamPlaylistMove, in playlist: String) async throws {
    let _: Ok = try await post("library/playlists/\(identifier(playlist))/items/move", edit)
  }

  private func identifier(_ id: String) throws -> String {
    guard UUID(uuidString: id) != nil else { throw URLError(.badURL) }
    return id
  }

  private func post<T: Decodable & Sendable>(_ path: String, _ payload: some Encodable & Sendable) async throws -> T {
    try await request("/\(path)", method: "POST", body: JSONEncoder().encode(payload))
  }

  private func request<T: Decodable & Sendable>(_ path: String, query: [String: String?] = [:],
                                               method: String = "GET", body: Data? = nil,
                                               timeout: TimeInterval = JamAPI.requestTimeout) async throws -> T {
    var parts = URLComponents(url: invitation.origin, resolvingAgainstBaseURL: false)
    parts?.path = "/api/v1/jam" + path
    let items = query.compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
    if !items.isEmpty {
      parts?.queryItems = items.sorted { $0.name < $1.name }
      let encoded = parts?.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
      parts?.percentEncodedQuery = encoded
    }
    guard let url = parts?.url else { throw URLError(.badURL) }
    var request = URLRequest(url: url, timeoutInterval: timeout)
    request.httpMethod = method
    if let body {
      request.httpBody = body
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    if path != "/join" {
      guard let token else { throw URLError(.userAuthenticationRequired) }
      request.setValue(token, forHTTPHeaderField: "X-Jam-Token")
    }
    let connection: URLSession
    switch path {
    case "/join", "/session", "/command", "/leave", "/name": connection = session ?? Self.controls
    default: connection = session ?? Self.catalog
    }
    let (data, response) = try await connection.data(for: request)
    try Task.checkCancellation()
    guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    guard (200..<300).contains(response.statusCode) else {
      let retryAfter = response.statusCode == 429 ? Self.parseRetryAfter(response) : nil
      if let envelope = try? JSONDecoder().decode(ErrorEnvelope.self, from: data) {
        let failure = envelope.error
        if let retryAfter {
          throw JamFailure(code: failure.code, message: failure.message, retryAfter: retryAfter)
        }
        throw failure
      }
      if response.statusCode == 429 {
        throw JamFailure(code: "rate_limited", message: "Too many requests. Try again in a moment.", retryAfter: retryAfter)
      }
      throw URLError(.badServerResponse)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }

  /// Public artwork never receives the participant token.
  func artwork(_ id: String, size: Int) async throws -> Data {
    guard UUID(uuidString: id) != nil else { throw URLError(.badURL) }
    let url = invitation.origin.appending(path: "/api/v1/art/\(id)/\(size)")
    let request = URLRequest(url: url, timeoutInterval: Self.requestTimeout)
    let (bytes, response) = try await (session ?? Self.covers).data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
    return bytes
  }

  private struct ErrorEnvelope: Decodable { let error: JamFailure }
}
