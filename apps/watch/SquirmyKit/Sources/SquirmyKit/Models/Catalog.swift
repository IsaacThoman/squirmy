import Foundation

/// Mirrors `packages/contracts/src/catalog.ts`.

/**
 * Where a track's audio can come from. `onDemand` plays for a requester (fetched when played)
 * and is unavailable for anyone else; `remote` is a file a provider keeps as part of the
 * collection, fetched when played, for everyone; `none` is unavailable for everyone.
 */
public enum TrackAvailability: String, TolerantEnum {
  case none
  case onDemand = "on_demand"
  case remote
  case server
  public static let fallback = TrackAvailability.none
}

public enum AlbumAvailability: String, TolerantEnum {
  case none
  case onDemand = "on_demand"
  case partial, full
  public static let fallback = AlbumAvailability.none
}

public enum AlbumType: String, TolerantEnum {
  case album, ep, single, compilation, live, soundtrack, other
  public static let fallback = AlbumType.other
}

/// Pixel sizes `GET /art/:id/:size` serves.
public let artSizes = [96, 160, 300, 600, 1200]

public struct Artwork: Codable, Sendable, Hashable {
  public var id: String
  /// Dominant colour as `#rrggbb`.
  public var color: String?
  /// Base64 ThumbHash placeholder.
  public var thumbhash: String?

  public init(id: String, color: String? = nil, thumbhash: String? = nil) {
    self.id = id
    self.color = color
    self.thumbhash = thumbhash
  }
}

public struct ArtistRef: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var name: String

  public init(id: String, name: String) {
    self.id = id
    self.name = name
  }
}

public struct ArtistSummary: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var name: String
  public var image: Artwork?
  public var inLibrary: Bool
  public var liked: Bool?
  public var blocked: Bool

  public init(id: String, name: String, image: Artwork? = nil, inLibrary: Bool = false, liked: Bool? = nil, blocked: Bool = false) {
    self.id = id
    self.name = name
    self.image = image
    self.inLibrary = inLibrary
    self.liked = liked
    self.blocked = blocked
  }

  enum CodingKeys: String, CodingKey { case id, name, image, inLibrary, liked, blocked }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.decode(String.self, forKey: .name)
    image = try c.decodeIfPresent(Artwork.self, forKey: .image)
    inLibrary = try c.decodeIfPresent(Bool.self, forKey: .inLibrary) ?? false
    liked = try c.decodeIfPresent(Bool.self, forKey: .liked)
    blocked = try c.decodeIfPresent(Bool.self, forKey: .blocked) ?? false
  }
}

public struct AlbumRef: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var title: String
  public var artwork: Artwork?

  public init(id: String, title: String, artwork: Artwork? = nil) {
    self.id = id
    self.title = title
    self.artwork = artwork
  }
}

public struct AlbumSummary: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var title: String
  public var artistCredit: String
  @Lossy public var artists: [ArtistRef]
  public var year: Int?
  public var type: AlbumType
  public var artwork: Artwork?
  public var availability: AlbumAvailability
  public var trackCount: Int
  public var ownedTrackCount: Int
  public var liked: Bool?

  public init(
    id: String, title: String, artistCredit: String, artists: [ArtistRef] = [], year: Int? = nil, type: AlbumType = .album,
    artwork: Artwork? = nil, availability: AlbumAvailability = .full, trackCount: Int = 0, ownedTrackCount: Int = 0, liked: Bool? = nil
  ) {
    self.id = id
    self.title = title
    self.artistCredit = artistCredit
    self.artists = artists
    self.year = year
    self.type = type
    self.artwork = artwork
    self.availability = availability
    self.trackCount = trackCount
    self.ownedTrackCount = ownedTrackCount
    self.liked = liked
  }

  enum CodingKeys: String, CodingKey { case id, title, artistCredit, artists, year, type, artwork, availability, trackCount, ownedTrackCount, liked }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    title = try c.decode(String.self, forKey: .title)
    artistCredit = try c.decodeIfPresent(String.self, forKey: .artistCredit) ?? ""
    _artists = try c.decode(Lossy<ArtistRef>.self, forKey: .artists)
    year = try c.decodeIfPresent(Int.self, forKey: .year)
    type = try c.decodeIfPresent(AlbumType.self, forKey: .type) ?? .album
    artwork = try c.decodeIfPresent(Artwork.self, forKey: .artwork)
    availability = try c.decodeIfPresent(AlbumAvailability.self, forKey: .availability) ?? .full
    trackCount = try c.decodeIfPresent(Int.self, forKey: .trackCount) ?? 0
    ownedTrackCount = try c.decodeIfPresent(Int.self, forKey: .ownedTrackCount) ?? 0
    liked = try c.decodeIfPresent(Bool.self, forKey: .liked)
  }
}

public struct TrackCredit: Codable, Sendable, Hashable {
  public var artist: ArtistRef
  public var role: String
  public var instrument: String?
}

/// A recording. `album` is the album it is shown in, which decides the artwork and the file played.
public struct TrackSummary: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var title: String
  public var artistCredit: String
  @Lossy public var artists: [ArtistRef]
  /// 0 when unknown.
  public var durationMs: Int
  public var album: AlbumRef?
  public var disc: Int?
  public var position: Int?
  public var availability: TrackAvailability
  /// The heart.
  public var liked: Bool
  public var explicit: Bool?
  @Lossy public var credits: [TrackCredit] = []
  public var hasLyrics: Bool?
  public var inLibrary: Bool
  public var rating: Int?
  /// The viewer blocked this song itself.
  public var blocked: Bool

  public init(
    id: String, title: String, artistCredit: String, artists: [ArtistRef] = [], durationMs: Int = 0, album: AlbumRef? = nil,
    disc: Int? = nil, position: Int? = nil, availability: TrackAvailability = .server, liked: Bool = false, explicit: Bool? = nil,
    hasLyrics: Bool? = nil, inLibrary: Bool = false, rating: Int? = nil, blocked: Bool = false
  ) {
    self.id = id
    self.title = title
    self.artistCredit = artistCredit
    self.artists = artists
    self.durationMs = durationMs
    self.album = album
    self.disc = disc
    self.position = position
    self.availability = availability
    self.liked = liked
    self.explicit = explicit
    self.hasLyrics = hasLyrics
    self.inLibrary = inLibrary
    self.rating = rating
    self.blocked = blocked
  }

  enum CodingKeys: String, CodingKey {
    case id, title, artistCredit, artists, durationMs, album, disc, position, availability, liked, explicit, credits, hasLyrics, inLibrary, rating, blocked
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    title = try c.decode(String.self, forKey: .title)
    artistCredit = try c.decodeIfPresent(String.self, forKey: .artistCredit) ?? ""
    _artists = try c.decode(Lossy<ArtistRef>.self, forKey: .artists)
    durationMs = try c.decodeIfPresent(Int.self, forKey: .durationMs) ?? 0
    album = try c.decodeIfPresent(AlbumRef.self, forKey: .album)
    disc = try c.decodeIfPresent(Int.self, forKey: .disc)
    position = try c.decodeIfPresent(Int.self, forKey: .position)
    availability = try c.decodeIfPresent(TrackAvailability.self, forKey: .availability) ?? .server
    liked = try c.decodeIfPresent(Bool.self, forKey: .liked) ?? false
    explicit = try c.decodeIfPresent(Bool.self, forKey: .explicit)
    _credits = try c.decode(Lossy<TrackCredit>.self, forKey: .credits)
    hasLyrics = try c.decodeIfPresent(Bool.self, forKey: .hasLyrics)
    inLibrary = try c.decodeIfPresent(Bool.self, forKey: .inLibrary) ?? false
    rating = try c.decodeIfPresent(Int.self, forKey: .rating)
    blocked = try c.decodeIfPresent(Bool.self, forKey: .blocked) ?? false
  }

  /// The first artist, for "Go to Artist".
  public var primaryArtist: ArtistRef? { artists.first }
}

public struct AlbumDisc: Codable, Sendable, Hashable {
  public var disc: Int
  public var title: String?
  @Lossy public var tracks: [TrackSummary]
}

public enum AlbumLibrary: String, TolerantEnum {
  case collection, saved
  case unknown = "__unknown"
  public static let fallback = AlbumLibrary.unknown
}

public struct AlbumDetail: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var title: String
  public var artistCredit: String
  @Lossy public var artists: [ArtistRef]
  public var year: Int?
  public var type: AlbumType
  public var artwork: Artwork?
  public var availability: AlbumAvailability
  public var trackCount: Int
  public var ownedTrackCount: Int
  public var releaseDate: String?
  @Lossy public var genres: [String]
  public var description: String?
  public var label: String?
  public var durationMs: Int
  @Lossy public var discs: [AlbumDisc]
  public var liked: Bool
  public var detailPending: Bool?
  public var library: AlbumLibrary?
  @Lossy public var versions: [AlbumSummary]
  public var moreBy: MoreBy?
  public var formatLabel: String?
  public var formatAccessibilityLabel: String?

  public struct MoreBy: Codable, Sendable, Hashable {
    public var artist: ArtistRef
    @Lossy public var albums: [AlbumSummary]
  }

  enum CodingKeys: String, CodingKey {
    case id, title, artistCredit, artists, year, type, artwork, availability, trackCount, ownedTrackCount, releaseDate, genres
    case description, label, durationMs, discs, liked, detailPending, library, versions, moreBy, formatLabel, formatAccessibilityLabel
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    title = try c.decode(String.self, forKey: .title)
    artistCredit = try c.decodeIfPresent(String.self, forKey: .artistCredit) ?? ""
    _artists = try c.decode(Lossy<ArtistRef>.self, forKey: .artists)
    year = try c.decodeIfPresent(Int.self, forKey: .year)
    type = try c.decodeIfPresent(AlbumType.self, forKey: .type) ?? .album
    artwork = try c.decodeIfPresent(Artwork.self, forKey: .artwork)
    availability = try c.decodeIfPresent(AlbumAvailability.self, forKey: .availability) ?? .full
    trackCount = try c.decodeIfPresent(Int.self, forKey: .trackCount) ?? 0
    ownedTrackCount = try c.decodeIfPresent(Int.self, forKey: .ownedTrackCount) ?? 0
    releaseDate = try c.decodeIfPresent(String.self, forKey: .releaseDate)
    _genres = try c.decode(Lossy<String>.self, forKey: .genres)
    description = try c.decodeIfPresent(String.self, forKey: .description)
    label = try c.decodeIfPresent(String.self, forKey: .label)
    durationMs = try c.decodeIfPresent(Int.self, forKey: .durationMs) ?? 0
    _discs = try c.decode(Lossy<AlbumDisc>.self, forKey: .discs)
    liked = try c.decodeIfPresent(Bool.self, forKey: .liked) ?? false
    detailPending = try c.decodeIfPresent(Bool.self, forKey: .detailPending)
    library = try c.decodeIfPresent(AlbumLibrary.self, forKey: .library)
    _versions = try c.decode(Lossy<AlbumSummary>.self, forKey: .versions)
    moreBy = try? c.decodeIfPresent(MoreBy.self, forKey: .moreBy)
    formatLabel = try c.decodeIfPresent(String.self, forKey: .formatLabel)
    formatAccessibilityLabel = try c.decodeIfPresent(String.self, forKey: .formatAccessibilityLabel)
  }

  /// Every song of every disc, in order.
  public var tracks: [TrackSummary] { discs.flatMap(\.tracks) }

  public var summary: AlbumSummary {
    AlbumSummary(
      id: id, title: title, artistCredit: artistCredit, artists: artists, year: year, type: type, artwork: artwork,
      availability: availability, trackCount: trackCount, ownedTrackCount: ownedTrackCount, liked: liked
    )
  }
}

public enum ArtistSectionKey: String, TolerantEnum {
  case album, mixtape, ep, single, live, compilation, soundtrack, other
  case appearsOn = "appears_on"
  public static let fallback = ArtistSectionKey.other
}

public struct ArtistSection: Codable, Sendable, Hashable {
  public var key: ArtistSectionKey
  public var title: String
  public var total: Int
  @Lossy public var items: [AlbumSummary]
}

public struct ArtistDetail: Codable, Sendable, Hashable, Identifiable {
  public var id: String
  public var name: String
  public var image: Artwork?
  public var inLibrary: Bool
  public var blocked: Bool
  public var disambiguation: String?
  public var bio: String?
  public var bioUrl: String?
  @Lossy public var genres: [String]
  public var liked: Bool
  @Lossy public var topTracks: [TrackSummary]
  @Lossy public var sections: [ArtistSection]
  public var releaseCount: Int
  public var ownedReleaseCount: Int
  @Lossy public var similar: [ArtistSummary]
  public var detailPending: Bool?

  enum CodingKeys: String, CodingKey {
    case id, name, image, inLibrary, blocked, disambiguation, bio, bioUrl, genres, liked, topTracks, sections, releaseCount, ownedReleaseCount, similar, detailPending
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.decode(String.self, forKey: .name)
    image = try c.decodeIfPresent(Artwork.self, forKey: .image)
    inLibrary = try c.decodeIfPresent(Bool.self, forKey: .inLibrary) ?? false
    blocked = try c.decodeIfPresent(Bool.self, forKey: .blocked) ?? false
    disambiguation = try c.decodeIfPresent(String.self, forKey: .disambiguation)
    bio = try c.decodeIfPresent(String.self, forKey: .bio)
    bioUrl = try c.decodeIfPresent(String.self, forKey: .bioUrl)
    _genres = try c.decode(Lossy<String>.self, forKey: .genres)
    liked = try c.decodeIfPresent(Bool.self, forKey: .liked) ?? false
    _topTracks = try c.decode(Lossy<TrackSummary>.self, forKey: .topTracks)
    _sections = try c.decode(Lossy<ArtistSection>.self, forKey: .sections)
    releaseCount = try c.decodeIfPresent(Int.self, forKey: .releaseCount) ?? 0
    ownedReleaseCount = try c.decodeIfPresent(Int.self, forKey: .ownedReleaseCount) ?? 0
    _similar = try c.decode(Lossy<ArtistSummary>.self, forKey: .similar)
    detailPending = try c.decodeIfPresent(Bool.self, forKey: .detailPending)
  }

  /// The newest release the artist leads, for "Latest release": by year, and where years tie the
  /// one the server lists first (its sections list newest first).
  public var latestRelease: AlbumSummary? {
    var latest: AlbumSummary?
    var latestYear = -1
    for album in sections.filter({ $0.key != .appearsOn }).flatMap(\.items) where (album.year ?? 0) > latestYear {
      latest = album
      latestYear = album.year ?? 0
    }
    return latest
  }

  public var summary: ArtistSummary {
    ArtistSummary(id: id, name: name, image: image, inLibrary: inLibrary, liked: liked, blocked: blocked)
  }
}

public struct LyricWord: Codable, Sendable, Hashable {
  public var startMs: Int
  public var endMs: Int
  public var text: String
}

public struct LyricLine: Codable, Sendable, Hashable {
  public var startMs: Int
  /// Empty for an instrumental gap.
  public var text: String
  public var words: [LyricWord]?
  public var translation: String?
  public var romanized: String?
}

public struct Lyrics: Codable, Sendable, Hashable {
  public var trackId: String
  public var synced: String?
  public var plain: String?
  public var instrumental: Bool
  public var source: String
  @Lossy public var lines: [LyricLine]
  /// The lookup is still running; ask again with `wait`.
  public var pending: Bool?

  enum CodingKeys: String, CodingKey { case trackId, synced, plain, instrumental, source, lines, pending }

  public init(trackId: String, synced: String? = nil, plain: String? = nil, instrumental: Bool = false, source: String = "", lines: [LyricLine] = [], pending: Bool? = nil) {
    self.trackId = trackId
    self.synced = synced
    self.plain = plain
    self.instrumental = instrumental
    self.source = source
    self.lines = lines
    self.pending = pending
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    trackId = try c.decode(String.self, forKey: .trackId)
    synced = try c.decodeIfPresent(String.self, forKey: .synced)
    plain = try c.decodeIfPresent(String.self, forKey: .plain)
    instrumental = try c.decodeIfPresent(Bool.self, forKey: .instrumental) ?? false
    source = try c.decodeIfPresent(String.self, forKey: .source) ?? ""
    _lines = try c.decode(Lossy<LyricLine>.self, forKey: .lines)
    pending = try c.decodeIfPresent(Bool.self, forKey: .pending)
  }

  /// Synced lines to follow the music with; empty when only plain text is known.
  public var isSynced: Bool { !lines.isEmpty }

  /// The synced line sung at `positionMs`: the last that has started; nil before the first.
  public func lineIndex(at positionMs: Double) -> Int? {
    var low = 0
    var high = lines.count
    while low < high {
      let middle = (low + high) / 2
      if Double(lines[middle].startMs) <= positionMs { low = middle + 1 } else { high = middle }
    }
    return low == 0 ? nil : low - 1
  }
}

/// `{ items, nextCursor }`.
public struct Page<Item: Codable & Sendable>: Codable, Sendable {
  @Lossy public var items: [Item]
  public var nextCursor: String?

  public init(items: [Item], nextCursor: String? = nil) {
    self.items = items
    self.nextCursor = nextCursor
  }

  enum CodingKeys: String, CodingKey { case items, nextCursor }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    _items = try c.decode(Lossy<Item>.self, forKey: .items)
    nextCursor = try c.decodeIfPresent(String.self, forKey: .nextCursor)
  }
}

extension Page: Equatable where Item: Equatable {}
extension Page: Hashable where Item: Hashable {}

public struct TrackSummariesResponse: Codable, Sendable, Equatable {
  public var tracks: [TrackSummary]
  public var requestedIds: [String]

  public init(tracks: [TrackSummary], requestedIds: [String] = []) {
    self.tracks = tracks
    self.requestedIds = requestedIds
  }

  enum CodingKeys: String, CodingKey { case tracks, requestedIds }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    guard let rawTracks = Self.decodeLossySlots(TrackSummary.self, from: c, forKey: .tracks) else {
      tracks = []
      requestedIds = []
      return
    }
    guard let rawIds = Self.decodeLossySlots(String.self, from: c, forKey: .requestedIds), !rawIds.isEmpty else {
      tracks = rawTracks.compactMap { $0 }
      requestedIds = []
      return
    }
    // Keep positional alignment with requestedIds when an entry fails to decode.
    var pairedTracks: [TrackSummary] = []
    var pairedIds: [String] = []
    let count = min(rawTracks.count, rawIds.count)
    pairedTracks.reserveCapacity(count)
    pairedIds.reserveCapacity(count)
    for index in 0..<count {
      if let track = rawTracks[index], let id = rawIds[index] {
        pairedTracks.append(track)
        pairedIds.append(id)
      }
    }
    tracks = pairedTracks
    requestedIds = pairedIds
  }

  private static func decodeLossySlots<T: Decodable>(
    _ type: T.Type,
    from container: KeyedDecodingContainer<CodingKeys>,
    forKey key: CodingKeys
  ) -> [T?]? {
    guard var unkeyed = try? container.nestedUnkeyedContainer(forKey: key) else { return nil }
    var slots: [T?] = []
    slots.reserveCapacity(unkeyed.count ?? 0)
    while !unkeyed.isAtEnd {
      if let value = try? unkeyed.decode(T.self) {
        slots.append(value)
      } else {
        guard (try? unkeyed.decode(SkippedValue.self)) != nil else { break }
        slots.append(nil)
      }
    }
    return slots
  }
}

public enum LibrarySort: String, Codable, Sendable, CaseIterable {
  case recent, title, artist, year
}

public enum LibraryItemsSort: String, Codable, Sendable, CaseIterable {
  case played, recent, title, artist, year
}
