import Foundation

/**
 * One request of the native API (`/api/v1`) and the type its answer decodes to. The API's
 * routes are the static members below, so a call reads `try await api.call(.album(id))` and a
 * cached load `cache.load(.album(id))`.
 */
public struct Endpoint<Response: Decodable & Sendable>: Sendable, Hashable {
  public var method: String
  /// Path under `/api/v1`, starting with `/`.
  public var path: String
  public var query: [URLQueryItem]
  public var body: Data?

  /// A GET.
  public init(_ path: String, query: [String: String?] = [:]) {
    self.init("GET", path, query: query)
  }

  public init(_ method: String, _ path: String, query: [String: String?] = [:], body: Data? = nil) {
    self.method = method
    self.path = path
    self.query = query.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }.sorted { $0.name < $1.name }
    self.body = body
  }

  init<Body: Encodable>(_ method: String, _ path: String, query: [String: String?] = [:], json: Body) {
    self.init(method, path, query: query, body: try? SquirmyJSON.encoder().encode(json))
  }

  /// Names the answer in the response cache: the path and query, never the token.
  public var cacheKey: String {
    guard !query.isEmpty else { return path }
    var components = URLComponents()
    components.queryItems = query
    let encoded = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B") ?? ""
    return encoded.isEmpty ? path : "\(path)?\(encoded)"
  }

  public var isCacheable: Bool { method == "GET" }
}

/// A path segment, percent-encoded.
func segment(_ value: String) -> String {
  value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? value
}

private func limit(_ value: Int?) -> String? { value.map(String.init) }

// MARK: Auth

extension Endpoint where Response == SetupStatus {
  public static var setupStatus: Self { Endpoint("/setup/status") }
}

extension Endpoint where Response == AuthResponse {
  public static func login(username: String, password: String, device: ClientDevice) -> Self {
    Endpoint("POST", "/auth/login", json: LoginRequest(username: username, password: password, device: device))
  }

  public static func loginTwoFactor(challenge: String, code: String, device: ClientDevice) -> Self {
    Endpoint("POST", "/auth/login/two-factor", json: TwoFactorLoginRequest(challenge: challenge, code: code, device: device))
  }
}

extension Endpoint where Response == Pairing {
  /// Starts a device-code sign-in: the watch shows the code and a QR of `verificationLink`.
  public static func startPairing(device: ClientDevice) -> Self {
    Endpoint("POST", "/auth/tv-pairing/start", json: StartPairingRequest(device: .init(id: device.id, name: device.name, kind: .watch)))
  }
}

private struct PollPairingRequest: Encodable { var deviceCode: String }

extension Endpoint where Response == PairingPoll {
  public static func pollPairing(deviceCode: String) -> Self {
    Endpoint("POST", "/auth/tv-pairing/poll", json: PollPairingRequest(deviceCode: deviceCode))
  }
}

extension Endpoint where Response == Ok {
  public static var logout: Self { Endpoint("POST", "/auth/logout") }
}

extension Endpoint where Response == User {
  public static var me: Self { Endpoint("/auth/me") }
}

// MARK: Browse

extension Endpoint where Response == HomeResponse {
  public static func home(timeZone: TimeZone = .current) -> Self { Endpoint("/home", query: ["tz": timeZone.identifier]) }
}

extension Endpoint where Response == Page<LibraryItem> {
  /// The Library's All: albums, artists, playlists and Liked Songs, pinned first.
  public static func libraryItems(sort: LibraryItemsSort = .played, limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/library/items", query: ["sort": sort.rawValue, "limit": limit(count), "cursor": cursor])
  }
}

extension Endpoint where Response == Page<AlbumSummary> {
  /// The Library's Albums screen, including subsequent pages and changes of sort.
  static func albumListPage(sort: LibrarySort = .title, cursor: String?) -> Self {
    .libraryAlbums(sort: sort, limit: 100, cursor: cursor)
  }

  /// The listener's saved albums and, if enabled, the server's collection.
  public static func libraryAlbums(sort: LibrarySort = .recent, limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/library/albums", query: ["sort": sort.rawValue, "limit": limit(count), "cursor": cursor])
  }

  /// The server's collection alone, independent of personal saves.
  public static func collectionAlbums(sort: LibrarySort = .recent, limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/collection/albums", query: ["sort": sort.rawValue, "limit": limit(count), "cursor": cursor])
  }

  public static func likedAlbums(limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/me/likes/album", query: ["limit": limit(count), "cursor": cursor])
  }

  /// One section of an artist page, paged.
  public static func artistReleases(_ artistId: String, section: ArtistSectionKey, limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/artists/\(segment(artistId))/releases", query: ["section": section.rawValue, "limit": limit(count), "cursor": cursor])
  }
}

extension Endpoint where Response == Page<ArtistSummary> {
  public static func libraryArtists(sort: LibrarySort = .title, limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/library/artists", query: ["sort": sort.rawValue, "limit": limit(count), "cursor": cursor])
  }

  public static func likedArtists(limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/me/likes/artist", query: ["limit": limit(count), "cursor": cursor])
  }
}

extension Endpoint where Response == Page<TrackSummary> {
  public static func libraryTracks(sort: LibrarySort = .recent, limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/library/tracks", query: ["sort": sort.rawValue, "limit": limit(count), "cursor": cursor])
  }

  /// Browsing, playback and downloads share the same page keys. PageQuery accepts at most 200.
  public static func likedTracks(limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/me/likes/track", query: ["limit": String(min(200, max(1, count ?? 200))), "cursor": cursor])
  }
}

extension Endpoint where Response == Page<PlaylistSummary> {
  public static func playlists(limit count: Int? = nil, cursor: String? = nil) -> Self {
    Endpoint("/playlists", query: ["limit": limit(count), "cursor": cursor])
  }
}

extension Endpoint where Response == AlbumDetail {
  public static func album(_ albumId: String) -> Self { Endpoint("/albums/\(segment(albumId))") }
}

extension Endpoint where Response == ArtistDetail {
  public static func artist(_ artistId: String) -> Self { Endpoint("/artists/\(segment(artistId))") }
}

extension Endpoint where Response == PlaylistDetail {
  public static func playlist(_ playlistId: String) -> Self { Endpoint("/playlists/\(segment(playlistId))") }

  /// Appends songs; `skipDuplicates` leaves out songs already in it.
  public static func addToPlaylist(_ playlistId: String, tracks: [(trackId: String, albumId: String?)], skipDuplicates: Bool = false) -> Self {
    Endpoint("POST", "/playlists/\(segment(playlistId))/items", json: AddPlaylistItems(tracks: tracks.map { .init(trackId: $0.trackId, albumId: $0.albumId) }, skipDuplicates: skipDuplicates ? true : nil))
  }
}

private struct AddPlaylistItems: Encodable {
  struct Track: Encodable {
    var trackId: String
    var albumId: String?
  }
  var tracks: [Track]
  var skipDuplicates: Bool?
}

private struct CreatePlaylist: Encodable { var name: String }

extension Endpoint where Response == PlaylistSummary {
  public static func createPlaylist(name: String) -> Self { Endpoint("POST", "/playlists", json: CreatePlaylist(name: name)) }
}

extension Endpoint where Response == MixDetail {
  public static func mix(_ mixId: String) -> Self { Endpoint("/mixes/\(segment(mixId))") }
  /// A song's Similar songs mix.
  public static func trackMix(_ trackId: String) -> Self { Endpoint("/mixes/track/\(segment(trackId))") }
  public static func albumMix(_ albumId: String) -> Self { Endpoint("/mixes/album/\(segment(albumId))") }
  public static func artistMix(_ artistId: String) -> Self { Endpoint("/mixes/artist/\(segment(artistId))") }
}

extension Endpoint where Response == TrackSummary {
  public static func track(_ trackId: String, albumId: String? = nil) -> Self {
    Endpoint("/tracks/\(segment(trackId))", query: ["albumId": albumId])
  }
}

private struct TrackSummariesRequest: Encodable {
  struct Track: Encodable {
    var id: String
    var albumId: String?
  }
  var tracks: [Track]
}

extension Endpoint where Response == TrackSummariesResponse {
  /// Hydrates up to 500 songs (queue entries, a downloaded playlist) in one call.
  public static func trackSummaries(_ tracks: [(id: String, albumId: String?)]) -> Self {
    Endpoint("POST", "/tracks/summaries", json: TrackSummariesRequest(tracks: tracks.prefix(500).map { .init(id: $0.id, albumId: $0.albumId) }))
  }
}

extension Endpoint where Response == Lyrics {
  public static func lyrics(_ trackId: String) -> Self { Endpoint("/tracks/\(segment(trackId))/lyrics") }
}

extension Endpoint where Response == SearchResponse {
  /// Siri and Shortcuts match playable server items, including playlists.
  static func intentSearch(_ query: String) -> Self {
    .search(query, limit: 4, scope: "server", catalog: false)
  }

  /// Searches the library and the catalog. `limit` is per kind (at most 50). `type` asks for one
  /// kind only (`track`, `album`, `artist`, `playlist`), `offset` skips that many of it (the next
  /// page, up to 450); `catalog: false` leaves the online catalog out (a library-only search).
  public static func search(_ q: String, limit count: Int = 10, scope: String? = nil, type: String? = nil, offset: Int = 0, catalog: Bool? = nil) -> Self {
    Endpoint("/search", query: [
      "q": q, "limit": String(count), "scope": scope, "type": type, "offset": offset > 0 ? String(offset) : nil,
      "catalog": catalog.map { $0 ? "true" : "false" },
    ])
  }
}

// MARK: Playback

extension Endpoint where Response == PlaybackDescriptor {
  public static func playback(_ trackId: String, _ query: PlaybackQuery) -> Self {
    Endpoint("/tracks/\(segment(trackId))/playback", query: [
      "albumId": query.albumId,
      "quality": query.quality.rawValue,
      "codecs": query.codecs.joined(separator: ","),
      "containers": query.fragmented ? "fmp4" : nil,
      "engine": "native",
      "download": query.download ? "true" : nil,
      "intent": query.intent?.rawValue,
    ])
  }
}

// MARK: Your music

extension Endpoint where Response == Ok {
  /// The heart: saves to the library.
  public static func like(_ type: LikeEntityType, _ entityId: String) -> Self {
    Endpoint("PUT", "/me/likes/\(type.rawValue)/\(segment(entityId))")
  }

  /// Pins to the top of the Library's All; Liked Songs by `likedSongsId`.
  public static func pin(_ kind: LibraryPinKind, _ entityId: String) -> Self {
    Endpoint("PUT", "/me/pins/\(kind.rawValue)/\(segment(entityId))")
  }

  public static func unpin(_ kind: LibraryPinKind, _ entityId: String) -> Self {
    Endpoint("DELETE", "/me/pins/\(kind.rawValue)/\(segment(entityId))")
  }

  /// Blocks a song for this user: it grays everywhere and never plays.
  public static func blockTrack(_ trackId: String) -> Self { Endpoint("PUT", "/me/blocked-tracks/\(segment(trackId))") }
  public static func unblockTrack(_ trackId: String) -> Self { Endpoint("DELETE", "/me/blocked-tracks/\(segment(trackId))") }
}

extension Endpoint where Response == UnlikeResponse {
  public static func unlike(_ type: LikeEntityType, _ entityId: String) -> Self {
    Endpoint("DELETE", "/me/likes/\(type.rawValue)/\(segment(entityId))")
  }
}

extension Endpoint where Response == UserSettings {
  public static var settings: Self { Endpoint("/me/settings") }
}

extension Endpoint where Response == ShareLink {
  public static func share(_ request: CreateShareRequest) -> Self { Endpoint("POST", "/me/shares", json: request) }
}
