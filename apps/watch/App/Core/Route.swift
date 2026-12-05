import Foundation

/**
 * A screen the app can open by name: deep links (`squirmy-watch://<route>`), the DEBUG
 * `SQUIRMY_ROUTE`, widgets and intents. The root view observes `AppModel.route`, navigates and
 * sets it back to nil. The names are listed in `apps/watch/README.md`.
 */
enum Route: Hashable, Sendable {
  case home
  case radio
  case library
  case search(String?)
  case downloads
  case settings
  case nowPlaying
  case queue
  case devices
  case lyrics
  case likedSongs
  case playlists
  case artists
  case albums
  case songs
  case album(String)
  case artist(String)
  case playlist(String)
  case mix(String)
  case signIn
  /// A See All, an artist's songs or releases, every downloaded song (`BrowseRoute`).
  case browse(BrowseRoute)

  /// `squirmy-watch://album/<id>`, or a bare name (`now-playing`) as `SQUIRMY_ROUTE` gives it.
  init?(_ text: String) {
    var path = text
    if let url = URL(string: text), url.scheme == "squirmy-watch" {
      path = ([url.host].compactMap { $0 } + url.pathComponents.filter { $0 != "/" }).joined(separator: "/")
      if let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "q" })?.value, path == "search" {
        self = .search(query)
        return
      }
    }
    if let browse = BrowseRoute(text) {
      self = .browse(browse)
      return
    }
    let parts = path.split(separator: "/").map(String.init)
    guard let name = parts.first else { return nil }
    let id = parts.count > 1 ? parts[1] : nil
    switch (name, id) {
    case ("home", _): self = .home
    case ("radio", _): self = .radio
    case ("library", _): self = .library
    case ("search", let query): self = .search(query)
    case ("downloads", _): self = .downloads
    case ("settings", _): self = .settings
    case ("now-playing", _), ("nowplaying", _): self = .nowPlaying
    case ("queue", _): self = .queue
    case ("devices", _): self = .devices
    case ("lyrics", _): self = .lyrics
    case ("liked", _), ("liked-songs", _): self = .likedSongs
    case ("playlists", nil): self = .playlists
    case ("artists", nil): self = .artists
    case ("albums", nil): self = .albums
    case ("songs", _): self = .songs
    case ("album", let id?): self = .album(id)
    case ("artist", let id?): self = .artist(id)
    case ("playlist", let id?): self = .playlist(id)
    case ("mix", let id?): self = .mix(id)
    case ("sign-in", _): self = .signIn
    default: return nil
    }
  }

  var url: URL {
    let path: String = switch self {
    case .home: "home"
    case .radio: "radio"
    case .library: "library"
    case .search(let query): query.map { "search?q=\($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")" } ?? "search"
    case .downloads: "downloads"
    case .settings: "settings"
    case .nowPlaying: "now-playing"
    case .queue: "queue"
    case .devices: "devices"
    case .lyrics: "lyrics"
    case .likedSongs: "liked"
    case .playlists: "playlists"
    case .artists: "artists"
    case .albums: "albums"
    case .songs: "songs"
    case .album(let id): "album/\(id)"
    case .artist(let id): "artist/\(id)"
    case .playlist(let id): "playlist/\(id)"
    case .mix(let id): "mix/\(id)"
    case .signIn: "sign-in"
    case .browse(let route): route.path
    }
    return URL(string: "squirmy-watch://\(path)")!
  }
}

extension AppModel {
  /// Opens a `squirmy-watch://` link.
  func open(_ url: URL) {
    if let route = Route(url.absoluteString) { self.route = route }
  }
}
