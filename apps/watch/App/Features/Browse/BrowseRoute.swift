import Foundation

/**
 * The browsing screens past the sections and the detail pages: a Home section's See All, one
 * kind of search result, an artist's songs, releases and similar artists, and every downloaded
 * song. `Route.browse` carries them, so deep links and `SQUIRMY_ROUTE` reach them too:
 *
 * | Route | Screen |
 * |---|---|
 * | `home/<section id>` | every item of a Home section |
 * | `search/<songs|artists|albums|playlists>?q=<text>` | every result of one kind |
 * | `artist/<id>/songs`, `artist/<id>/releases/<section>`, `artist/<id>/similar` | an artist's lists |
 * | `similar/track/<id>`, `similar/album/<id>` | songs like a song or an album (the server's mix) |
 * | `downloads/songs` | every song on the watch |
 */
enum BrowseRoute: Hashable, Sendable {
  case homeSection(String)
  case searchResults(query: String, kind: SearchSection)
  case artistSongs(String)
  case artistReleases(String, ArtistSectionKey)
  case similarArtists(String)
  case similarSongs(SimilarSeed, String)
  case downloadedSongs

  /// What a Similar songs mix starts from.
  enum SimilarSeed: String, Hashable, Sendable {
    case track, album, artist
  }

  /// The kinds Search lists, each with its own See All.
  enum SearchSection: String, Hashable, Sendable, CaseIterable {
    case songs, artists, albums, playlists

    var title: String { rawValue.capitalized }
  }

  /// `squirmy-watch://home/made-for-you`, or `home/made-for-you` as `SQUIRMY_ROUTE` gives it.
  init?(_ text: String) {
    var path = text
    var query: String?
    if let url = URL(string: text), url.scheme == "squirmy-watch" {
      path = ([url.host].compactMap { $0 } + url.pathComponents.filter { $0 != "/" }).joined(separator: "/")
      query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value
    } else if let mark = text.firstIndex(of: "?") {
      path = String(text[..<mark])
      query = URLComponents(string: "x:" + text[mark...])?.queryItems?.first { $0.name == "q" }?.value
    }
    let parts = path.split(separator: "/").map(String.init)
    switch parts.count {
    case 2 where parts[0] == "home":
      self = .homeSection(parts[1])
    case 2 where parts[0] == "search":
      guard let kind = SearchSection(rawValue: parts[1]), let query, !query.isEmpty else { return nil }
      self = .searchResults(query: query, kind: kind)
    case 2 where parts == ["downloads", "songs"]:
      self = .downloadedSongs
    case 3 where parts[0] == "artist" && parts[2] == "songs":
      self = .artistSongs(parts[1])
    case 3 where parts[0] == "artist" && parts[2] == "similar":
      self = .similarArtists(parts[1])
    case 3 where parts[0] == "similar":
      guard let seed = SimilarSeed(rawValue: parts[1]) else { return nil }
      self = .similarSongs(seed, parts[2])
    case 4 where parts[0] == "artist" && parts[2] == "releases":
      self = .artistReleases(parts[1], ArtistSectionKey(rawValue: parts[3]) ?? .album)
    default:
      return nil
    }
  }

  var path: String {
    switch self {
    case .homeSection(let id): return "home/\(id)"
    case .searchResults(let query, let kind):
      var components = URLComponents()
      components.queryItems = [URLQueryItem(name: "q", value: query)]
      let encoded = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B") ?? ""
      return "search/\(kind.rawValue)?\(encoded)"
    case .artistSongs(let id): return "artist/\(id)/songs"
    case .artistReleases(let id, let key): return "artist/\(id)/releases/\(key.rawValue)"
    case .similarArtists(let id): return "artist/\(id)/similar"
    case .similarSongs(let seed, let id): return "similar/\(seed.rawValue)/\(id)"
    case .downloadedSongs: return "downloads/songs"
    }
  }
}
