import Foundation

/// Mirrors `packages/contracts/src/userdata.ts`, `radio.ts`, `search.ts` and `settings.ts`.

public enum LikeEntityType: String, Codable, Sendable {
  case track, album, artist
}

public enum LibraryPinKind: String, Codable, Sendable {
  case album, artist, playlist, liked
}

/// The id Liked Songs is pinned and recorded under.
public let likedSongsId = "00000000-0000-0000-0000-000000000000"

public struct UnlikeResponse: Codable, Sendable {
  public var ok: Bool?
  public var savedAt: String?
}

public struct PlaylistSummary: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var name: String
  public var description: String?
  public var ownerId: String
  public var ownerName: String
  public var isPublic: Bool
  public var trackCount: Int
  public var durationMs: Int
  @Lossy public var artworks: [Artwork]
  public var updatedAt: String?
  public var collaboratorRole: String?
  public var smart: Bool

  public init(
    id: String, name: String, description: String? = nil, ownerId: String = "", ownerName: String = "", isPublic: Bool = false,
    trackCount: Int = 0, durationMs: Int = 0, artworks: [Artwork] = [], updatedAt: String? = nil, collaboratorRole: String? = nil, smart: Bool = false
  ) {
    self.id = id
    self.name = name
    self.description = description
    self.ownerId = ownerId
    self.ownerName = ownerName
    self.isPublic = isPublic
    self.trackCount = trackCount
    self.durationMs = durationMs
    self.artworks = artworks
    self.updatedAt = updatedAt
    self.collaboratorRole = collaboratorRole
    self.smart = smart
  }

  enum CodingKeys: String, CodingKey { case id, name, description, ownerId, ownerName, isPublic, trackCount, durationMs, artworks, updatedAt, collaboratorRole, smart }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.decode(String.self, forKey: .name)
    description = try c.decodeIfPresent(String.self, forKey: .description)
    ownerId = try c.decodeIfPresent(String.self, forKey: .ownerId) ?? ""
    ownerName = try c.decodeIfPresent(String.self, forKey: .ownerName) ?? ""
    isPublic = try c.decodeIfPresent(Bool.self, forKey: .isPublic) ?? false
    trackCount = try c.decodeIfPresent(Int.self, forKey: .trackCount) ?? 0
    durationMs = try c.decodeIfPresent(Int.self, forKey: .durationMs) ?? 0
    _artworks = try c.decode(Lossy<Artwork>.self, forKey: .artworks)
    updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
    collaboratorRole = try c.decodeIfPresent(String.self, forKey: .collaboratorRole)
    smart = try c.decodeIfPresent(Bool.self, forKey: .smart) ?? false
  }

  /// The user may add songs: they own it, or collaborate on it. Smart playlists fill themselves.
  public func canAdd(userId: String) -> Bool {
    !smart && (ownerId == userId || collaboratorRole != nil)
  }
}

public struct PlaylistItem: Codable, Sendable, Hashable, Identifiable {
  public var itemId: String
  public var addedAt: String?
  public var track: TrackSummary
  public var id: String { itemId }
}

public struct PlaylistDetail: Codable, Sendable, Hashable, Identifiable {
  public var summary: PlaylistSummary
  @Lossy public var items: [PlaylistItem]

  public var id: String { summary.id }
  public var tracks: [TrackSummary] { items.map(\.track) }

  enum CodingKeys: String, CodingKey { case items }

  public init(summary: PlaylistSummary, items: [PlaylistItem]) {
    self.summary = summary
    self.items = items
  }

  public init(from decoder: Decoder) throws {
    summary = try PlaylistSummary(from: decoder)
    let c = try decoder.container(keyedBy: CodingKeys.self)
    _items = try c.decode(Lossy<PlaylistItem>.self, forKey: .items)
  }

  public func encode(to encoder: Encoder) throws {
    try summary.encode(to: encoder)
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(items, forKey: .items)
  }
}

/// An item of the Library's All (`GET /library/items`).
public enum LibraryItem: Codable, Sendable, Hashable, Identifiable {
  case album(AlbumSummary, playedAt: String?, pinned: Bool)
  case artist(ArtistSummary, playedAt: String?, pinned: Bool)
  case playlist(PlaylistSummary, playedAt: String?, pinned: Bool)
  case liked(playedAt: String?, pinned: Bool)

  enum CodingKeys: String, CodingKey { case kind, album, artist, playlist, playedAt, pinned }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let playedAt = try c.decodeIfPresent(String.self, forKey: .playedAt)
    let pinned = try c.decodeIfPresent(Bool.self, forKey: .pinned) ?? false
    switch try c.decode(String.self, forKey: .kind) {
    case "album": self = .album(try c.decode(AlbumSummary.self, forKey: .album), playedAt: playedAt, pinned: pinned)
    case "artist": self = .artist(try c.decode(ArtistSummary.self, forKey: .artist), playedAt: playedAt, pinned: pinned)
    case "playlist": self = .playlist(try c.decode(PlaylistSummary.self, forKey: .playlist), playedAt: playedAt, pinned: pinned)
    case "liked": self = .liked(playedAt: playedAt, pinned: pinned)
    case let kind: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown library item \(kind)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .album(let album, let playedAt, let pinned):
      try c.encode("album", forKey: .kind); try c.encode(album, forKey: .album); try c.encodeIfPresent(playedAt, forKey: .playedAt); try c.encode(pinned, forKey: .pinned)
    case .artist(let artist, let playedAt, let pinned):
      try c.encode("artist", forKey: .kind); try c.encode(artist, forKey: .artist); try c.encodeIfPresent(playedAt, forKey: .playedAt); try c.encode(pinned, forKey: .pinned)
    case .playlist(let playlist, let playedAt, let pinned):
      try c.encode("playlist", forKey: .kind); try c.encode(playlist, forKey: .playlist); try c.encodeIfPresent(playedAt, forKey: .playedAt); try c.encode(pinned, forKey: .pinned)
    case .liked(let playedAt, let pinned):
      try c.encode("liked", forKey: .kind); try c.encodeIfPresent(playedAt, forKey: .playedAt); try c.encode(pinned, forKey: .pinned)
    }
  }

  public var id: String {
    switch self {
    case .album(let album, _, _): "album:\(album.id)"
    case .artist(let artist, _, _): "artist:\(artist.id)"
    case .playlist(let playlist, _, _): "playlist:\(playlist.id)"
    case .liked: "liked"
    }
  }

  public var pinned: Bool {
    switch self {
    case .album(_, _, let pinned), .artist(_, _, let pinned), .playlist(_, _, let pinned), .liked(_, let pinned): pinned
    }
  }

  public var playedAt: String? {
    switch self {
    case .album(_, let playedAt, _), .artist(_, let playedAt, _), .playlist(_, let playedAt, _), .liked(let playedAt, _): playedAt
    }
  }

  /// What a pin names it by.
  public var pinTarget: (kind: LibraryPinKind, id: String) {
    switch self {
    case .album(let album, _, _): (.album, album.id)
    case .artist(let artist, _, _): (.artist, artist.id)
    case .playlist(let playlist, _, _): (.playlist, playlist.id)
    case .liked: (.liked, likedSongsId)
    }
  }
}

public struct MixSeed: Codable, Sendable, Hashable {
  public var type: String
  public var id: String
}

public struct MixSummary: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var name: String
  public var description: String
  @Lossy public var artworks: [Artwork]
  public var trackCount: Int
  public var durationMs: Int
  public var generatedAt: String?
  public var seed: MixSeed?

  public init(id: String, name: String, description: String = "", artworks: [Artwork] = [], trackCount: Int = 0, durationMs: Int = 0, generatedAt: String? = nil, seed: MixSeed? = nil) {
    self.id = id
    self.name = name
    self.description = description
    self.artworks = artworks
    self.trackCount = trackCount
    self.durationMs = durationMs
    self.generatedAt = generatedAt
    self.seed = seed
  }

  enum CodingKeys: String, CodingKey { case id, name, description, artworks, trackCount, durationMs, generatedAt, seed }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.decode(String.self, forKey: .name)
    description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    _artworks = try c.decode(Lossy<Artwork>.self, forKey: .artworks)
    trackCount = try c.decodeIfPresent(Int.self, forKey: .trackCount) ?? 0
    durationMs = try c.decodeIfPresent(Int.self, forKey: .durationMs) ?? 0
    generatedAt = try c.decodeIfPresent(String.self, forKey: .generatedAt)
    seed = try? c.decodeIfPresent(MixSeed.self, forKey: .seed)
  }
}

public struct MixDetail: Codable, Sendable, Hashable, Identifiable {
  public var summary: MixSummary
  @Lossy public var tracks: [TrackSummary]
  public var id: String { summary.id }

  enum CodingKeys: String, CodingKey { case tracks }

  public init(summary: MixSummary, tracks: [TrackSummary]) {
    self.summary = summary
    self.tracks = tracks
  }

  public init(from decoder: Decoder) throws {
    summary = try MixSummary(from: decoder)
    let c = try decoder.container(keyedBy: CodingKeys.self)
    _tracks = try c.decode(Lossy<TrackSummary>.self, forKey: .tracks)
  }

  public func encode(to encoder: Encoder) throws {
    try summary.encode(to: encoder)
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(tracks, forKey: .tracks)
  }
}

/// A radio station preset (`RadioPreset`).
public enum RadioPreset: Codable, Sendable, Hashable {
  case mood(String)
  case decade(Int)
  case deepCuts
  case unknown(String)

  enum CodingKeys: String, CodingKey { case type, mood, decade }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    switch try c.decode(String.self, forKey: .type) {
    case "mood": self = .mood(try c.decode(String.self, forKey: .mood))
    case "decade": self = .decade(try c.decode(Int.self, forKey: .decade))
    case "deep-cuts": self = .deepCuts
    case let type: self = .unknown(type)
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .mood(let mood): try c.encode("mood", forKey: .type); try c.encode(mood, forKey: .mood)
    case .decade(let decade): try c.encode("decade", forKey: .type); try c.encode(decade, forKey: .decade)
    case .deepCuts: try c.encode("deep-cuts", forKey: .type)
    case .unknown(let type): try c.encode(type, forKey: .type)
    }
  }

  /// The moods the server offers (`radioMoods`), in its order.
  public static let moods: [(id: String, title: String)] = [
    ("chill", "Chill"), ("focus", "Focus"), ("energetic", "Energetic"), ("late_night", "Late night"), ("upbeat", "Upbeat"),
  ]

  public var title: String {
    switch self {
    case .mood(let mood): Self.moods.first { $0.id == mood }?.title ?? mood.capitalized
    case .decade(let decade): "\(decade)s"
    case .deepCuts: "Deep cuts"
    case .unknown: "Station"
    }
  }
}

public struct StationSummary: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var title: String
  public var preset: RadioPreset
  public var startTrackId: String
  public var artwork: Artwork?
}

public struct RadioSummary: Codable, Sendable, Hashable, Identifiable {
  public var seed: String
  public var id: String
  public var title: String
  public var subtitle: String?
  public var albumId: String?
  public var artwork: Artwork?
}

/// `POST /radio/...`: the context to play with and the tracks.
public struct RadioResponse: Codable, Sendable, Hashable {
  public var context: PlaybackContext
  public var tracks: [QueueSeed]
}

public enum HomeItem: Codable, Sendable, Hashable, Identifiable {
  case album(AlbumSummary)
  case artist(ArtistSummary)
  case playlist(PlaylistSummary)
  case liked
  case mix(MixSummary)
  case radio(RadioSummary)
  case station(StationSummary)

  enum CodingKeys: String, CodingKey { case kind, album, artist, playlist, mix, radio, station }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "album": self = .album(try c.decode(AlbumSummary.self, forKey: .album))
    case "artist": self = .artist(try c.decode(ArtistSummary.self, forKey: .artist))
    case "playlist": self = .playlist(try c.decode(PlaylistSummary.self, forKey: .playlist))
    case "liked": self = .liked
    case "mix": self = .mix(try c.decode(MixSummary.self, forKey: .mix))
    case "radio": self = .radio(try c.decode(RadioSummary.self, forKey: .radio))
    case "station": self = .station(try c.decode(StationSummary.self, forKey: .station))
    case let kind: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown home item \(kind)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .album(let value): try c.encode("album", forKey: .kind); try c.encode(value, forKey: .album)
    case .artist(let value): try c.encode("artist", forKey: .kind); try c.encode(value, forKey: .artist)
    case .playlist(let value): try c.encode("playlist", forKey: .kind); try c.encode(value, forKey: .playlist)
    case .liked: try c.encode("liked", forKey: .kind)
    case .mix(let value): try c.encode("mix", forKey: .kind); try c.encode(value, forKey: .mix)
    case .radio(let value): try c.encode("radio", forKey: .kind); try c.encode(value, forKey: .radio)
    case .station(let value): try c.encode("station", forKey: .kind); try c.encode(value, forKey: .station)
    }
  }

  public var id: String {
    switch self {
    case .album(let value): "album:\(value.id)"
    case .artist(let value): "artist:\(value.id)"
    case .playlist(let value): "playlist:\(value.id)"
    case .liked: "liked"
    case .mix(let value): "mix:\(value.id)"
    case .radio(let value): "radio:\(value.seed):\(value.id)"
    case .station(let value): "station:\(value.id)"
    }
  }

  /// The cover a card shows: the item's own, or the first of a playlist's or mix's.
  public var artwork: Artwork? {
    switch self {
    case .album(let value): value.artwork
    case .artist(let value): value.image
    case .playlist(let value): value.artworks.first
    case .liked: nil
    case .mix(let value): value.artworks.first
    case .radio(let value): value.artwork
    case .station(let value): value.artwork
    }
  }

  public var title: String {
    switch self {
    case .album(let value): value.title
    case .artist(let value): value.name
    case .playlist(let value): value.name
    case .liked: "Liked Songs"
    case .mix(let value): value.name
    case .radio(let value): value.title
    case .station(let value): value.title
    }
  }

  public var subtitle: String? {
    switch self {
    case .album(let value): value.artistCredit
    case .artist: "Artist"
    case .playlist(let value): value.ownerName.isEmpty ? "Playlist" : value.ownerName
    case .liked: "Playlist"
    case .mix(let value): value.description.isEmpty ? "Mix" : value.description
    case .radio(let value): value.subtitle ?? "Radio"
    case .station: "Station"
    }
  }
}

/// A rail of Home. A kind this build does not know decodes as `unknown` and is not shown.
public enum HomeSection: Codable, Sendable, Hashable, Identifiable {
  case albums(id: String, title: String, albums: [AlbumSummary])
  case artists(id: String, title: String, artists: [ArtistSummary])
  case tracks(id: String, title: String, tracks: [TrackSummary])
  case playlists(id: String, title: String, playlists: [PlaylistSummary])
  case stations(id: String, title: String, stations: [StationSummary])
  case items(id: String, title: String, items: [HomeItem])
  case unknown(id: String, title: String)

  enum CodingKeys: String, CodingKey { case kind, id, title, albums, artists, tracks, playlists, stations, items }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let id = try c.decodeIfPresent(String.self, forKey: .id) ?? UUID().uuidString
    let title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    switch try c.decodeIfPresent(String.self, forKey: .kind) ?? "" {
    case "albums": self = .albums(id: id, title: title, albums: try c.decode(Lossy<AlbumSummary>.self, forKey: .albums).wrappedValue)
    case "artists": self = .artists(id: id, title: title, artists: try c.decode(Lossy<ArtistSummary>.self, forKey: .artists).wrappedValue)
    case "tracks": self = .tracks(id: id, title: title, tracks: try c.decode(Lossy<TrackSummary>.self, forKey: .tracks).wrappedValue)
    case "playlists": self = .playlists(id: id, title: title, playlists: try c.decode(Lossy<PlaylistSummary>.self, forKey: .playlists).wrappedValue)
    case "stations": self = .stations(id: id, title: title, stations: try c.decode(Lossy<StationSummary>.self, forKey: .stations).wrappedValue)
    case "items": self = .items(id: id, title: title, items: try c.decode(Lossy<HomeItem>.self, forKey: .items).wrappedValue)
    default: self = .unknown(id: id, title: title)
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(id, forKey: .id)
    try c.encode(title, forKey: .title)
    switch self {
    case .albums(_, _, let value): try c.encode("albums", forKey: .kind); try c.encode(value, forKey: .albums)
    case .artists(_, _, let value): try c.encode("artists", forKey: .kind); try c.encode(value, forKey: .artists)
    case .tracks(_, _, let value): try c.encode("tracks", forKey: .kind); try c.encode(value, forKey: .tracks)
    case .playlists(_, _, let value): try c.encode("playlists", forKey: .kind); try c.encode(value, forKey: .playlists)
    case .stations(_, _, let value): try c.encode("stations", forKey: .kind); try c.encode(value, forKey: .stations)
    case .items(_, _, let value): try c.encode("items", forKey: .kind); try c.encode(value, forKey: .items)
    case .unknown: try c.encode("unknown", forKey: .kind)
    }
  }

  public var id: String {
    switch self {
    case .albums(let id, _, _), .artists(let id, _, _), .tracks(let id, _, _), .playlists(let id, _, _), .stations(let id, _, _), .items(let id, _, _), .unknown(let id, _): id
    }
  }

  public var title: String {
    switch self {
    case .albums(_, let title, _), .artists(_, let title, _), .tracks(_, let title, _), .playlists(_, let title, _), .stations(_, let title, _), .items(_, let title, _), .unknown(_, let title): title
    }
  }

  /// Every section as cards. Tracks are not cards: a track rail is a list of songs (see `tracks`).
  public var cards: [HomeItem] {
    switch self {
    case .albums(_, _, let value): value.map(HomeItem.album)
    case .artists(_, _, let value): value.map(HomeItem.artist)
    case .playlists(_, _, let value): value.map(HomeItem.playlist)
    case .stations(_, _, let value): value.map(HomeItem.station)
    case .items(_, _, let value): value
    case .tracks, .unknown: []
    }
  }

  public var isEmpty: Bool {
    switch self {
    case .tracks(_, _, let tracks): tracks.isEmpty
    case .unknown: true
    default: cards.isEmpty
    }
  }
}

public struct HomeResponse: Codable, Sendable, Hashable {
  @Lossy public var sections: [HomeSection]

  public init(sections: [HomeSection]) { self.sections = sections }

  enum CodingKeys: String, CodingKey { case sections }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    _sections = try c.decode(Lossy<HomeSection>.self, forKey: .sections)
  }
}

public struct SearchTopResult: Codable, Sendable, Hashable {
  public var type: String
  public var id: String
}

/// One result's place in the single list a client shows, all kinds mixed (`SearchRanked`); `score` is 0–1.
public struct SearchRanked: Codable, Sendable, Hashable {
  public var type: String
  public var id: String
  public var score: Double
}

public struct SearchResults: Codable, Sendable, Hashable {
  @Lossy public var artists: [ArtistSummary]
  @Lossy public var albums: [AlbumSummary]
  @Lossy public var tracks: [TrackSummary]
  @Lossy public var playlists: [PlaylistSummary]
  public var top: SearchTopResult?
  /// Artists, albums and songs in one list, best first, for Top Results.
  @Lossy public var ranked: [SearchRanked]

  public init(
    artists: [ArtistSummary] = [], albums: [AlbumSummary] = [], tracks: [TrackSummary] = [], playlists: [PlaylistSummary] = [], top: SearchTopResult? = nil,
    ranked: [SearchRanked] = []
  ) {
    self.artists = artists
    self.albums = albums
    self.tracks = tracks
    self.playlists = playlists
    self.top = top
    self.ranked = ranked
  }

  enum CodingKeys: String, CodingKey { case artists, albums, tracks, playlists, top, ranked }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    _artists = try c.decode(Lossy<ArtistSummary>.self, forKey: .artists)
    _albums = try c.decode(Lossy<AlbumSummary>.self, forKey: .albums)
    _tracks = try c.decode(Lossy<TrackSummary>.self, forKey: .tracks)
    // Only the library's answer lists playlists; the catalog's leaves them out.
    _playlists = try c.decodeIfPresent(Lossy<PlaylistSummary>.self, forKey: .playlists) ?? Lossy(wrappedValue: [])
    top = try? c.decodeIfPresent(SearchTopResult.self, forKey: .top)
    _ranked = try c.decode(Lossy<SearchRanked>.self, forKey: .ranked)
  }

  public var isEmpty: Bool { artists.isEmpty && albums.isEmpty && tracks.isEmpty && playlists.isEmpty }
}

public enum CatalogStatus: String, TolerantEnum {
  case ready, pending, failed
  public static let fallback = CatalogStatus.ready
}

public struct SearchResponse: Codable, Sendable, Hashable {
  public var library: SearchResults
  public var catalog: SearchResults?
  public var catalogStatus: CatalogStatus

  public init(library: SearchResults, catalog: SearchResults? = nil, catalogStatus: CatalogStatus = .ready) {
    self.library = library
    self.catalog = catalog
    self.catalogStatus = catalogStatus
  }

  enum CodingKeys: String, CodingKey { case library, catalog, catalogStatus }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    library = try c.decode(SearchResults.self, forKey: .library)
    catalog = try? c.decodeIfPresent(SearchResults.self, forKey: .catalog)
    catalogStatus = try c.decodeIfPresent(CatalogStatus.self, forKey: .catalogStatus) ?? .ready
  }
}

public enum StreamQuality: String, TolerantEnum {
  case original, high
  case dataSaver = "data_saver"
  public static let fallback = StreamQuality.high

  public var label: String {
    switch self {
    case .original: "Original"
    case .high: "High"
    case .dataSaver: "Data Saver"
    }
  }
}

public enum NormalizationMode: String, TolerantEnum {
  case off, track, album, auto
  public static let fallback = NormalizationMode.auto
}

/// `GET /me/settings`: the fields the watch reads.
public struct UserSettings: Codable, Sendable, Hashable {
  public var normalization: NormalizationMode
  public var normalizationTarget: Double
  public var qualityWifi: StreamQuality
  public var qualityCellular: StreamQuality
  public var downloadQuality: StreamQuality
  public var downloadOnWifiOnly: Bool
  public var allowExplicit: Bool

  public init(
    normalization: NormalizationMode = .auto, normalizationTarget: Double = -18, qualityWifi: StreamQuality = .original,
    qualityCellular: StreamQuality = .high, downloadQuality: StreamQuality = .original, downloadOnWifiOnly: Bool = true, allowExplicit: Bool = true
  ) {
    self.normalization = normalization
    self.normalizationTarget = normalizationTarget
    self.qualityWifi = qualityWifi
    self.qualityCellular = qualityCellular
    self.downloadQuality = downloadQuality
    self.downloadOnWifiOnly = downloadOnWifiOnly
    self.allowExplicit = allowExplicit
  }

  enum CodingKeys: String, CodingKey { case normalization, normalizationTarget, qualityWifi, qualityCellular, downloadQuality, downloadOnWifiOnly, allowExplicit }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    normalization = try c.decodeIfPresent(NormalizationMode.self, forKey: .normalization) ?? .auto
    normalizationTarget = try c.decodeIfPresent(Double.self, forKey: .normalizationTarget) ?? -18
    qualityWifi = try c.decodeIfPresent(StreamQuality.self, forKey: .qualityWifi) ?? .original
    qualityCellular = try c.decodeIfPresent(StreamQuality.self, forKey: .qualityCellular) ?? .high
    downloadQuality = try c.decodeIfPresent(StreamQuality.self, forKey: .downloadQuality) ?? .original
    downloadOnWifiOnly = try c.decodeIfPresent(Bool.self, forKey: .downloadOnWifiOnly) ?? true
    allowExplicit = try c.decodeIfPresent(Bool.self, forKey: .allowExplicit) ?? true
  }
}

/// `POST /me/shares`: a public link to a song, album or playlist.
public struct ShareLink: Codable, Sendable, Hashable {
  public var id: String
  public var kind: ShareKind
  public var targetId: String
  public var title: String
  public var subtitle: String?
  /// The page's path on the server, `/s/<token>`: only on create.
  public var url: String?

  /// The link to show or hand to the share sheet: `url` resolved against the server root.
  public func link(base: URL) -> URL? {
    guard let url else { return nil }
    return resolveStreamURL(base: base, url)
  }
}

public enum ShareKind: String, TolerantEnum {
  case album, playlist, track, unknown
  public static let fallback = ShareKind.unknown
}

public enum ShareExpiry: String, Codable, Sendable, CaseIterable {
  case day = "1d", week = "7d", month = "30d", never
}

public struct CreateShareRequest: Codable, Sendable, Hashable {
  public var kind: ShareKind
  public var id: String
  public var albumId: String?
  public var expiresIn: ShareExpiry

  public init(kind: ShareKind, id: String, albumId: String? = nil, expiresIn: ShareExpiry = .week) {
    self.kind = kind
    self.id = id
    self.albumId = albumId
    self.expiresIn = expiresIn
  }
}
