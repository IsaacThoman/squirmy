import SwiftUI

/**
 * What a "…" menu is about. Every screen opens one in a line (see `ActionMenu.swift`):
 * `navigator.showMenu(.track(track))`, `MenuButton(.album(album))`, `.actionMenu(.track(track))`.
 */
enum MenuSubject: Hashable {
  /// The song playing, from Now Playing: its output, queue and lyrics come first.
  case nowPlaying
  case track(TrackSummary, shownOn: ShownOn = ShownOn())
  /// `pinned` where the screen knows it (the Library's items); nil leaves Pin out.
  case album(AlbumSummary, pinned: Bool? = nil)
  case playlist(PlaylistSummary, pinned: Bool? = nil)
  case mix(MixSummary)
  case artist(ArtistSummary, pinned: Bool? = nil)
  case liked(pinned: Bool? = nil)

  /// A menu whose screen does not say whether its subject is pinned: the menu looks it up
  /// (`AppModel.menuPins(for:albumInLibrary:)`) and offers Pin or Unpin once it knows.
  var looksUpPins: Bool {
    switch self {
    case .nowPlaying, .album(_, nil), .playlist(_, nil), .artist(_, nil), .liked(nil): true
    default: false
    }
  }

  /// The page a song's row is on, which its menu does not offer to open again.
  struct ShownOn: Hashable {
    var albumId: String?
    var artistId: String?
    /// The list the row is in (`ContinueList`), for "Continue from here" when it is the song playing from another one.
    var continueList: ContinueList?
    init(albumId: String? = nil, artistId: String? = nil, continueList: ContinueList? = nil) {
      self.albumId = albumId
      self.artistId = artistId
      self.continueList = continueList
    }
  }
}

/// One entry of a menu: a tall pill with its title, an optional line under it, and a glyph.
struct MenuItem: Identifiable {
  enum Action {
    /// Does something, then closes the menu.
    case run(@MainActor () async -> Void)
    /// Closes everything and opens a screen.
    case open(Route)
    /// Shows a player page in the menu's place.
    case page(PlayerPage)
    /// Pushes a picker.
    case step(SheetStep)
  }

  let id: String
  var title: String
  var subtitle: String?
  var symbol: String
  var destructive = false
  /// Starts a new group, with space above it.
  var startsGroup = false
  /// The title where one line has no room for it, its rest on a line under it ("Remove", "from library").
  var short: (title: String, subtitle: String)?
  /// What VoiceOver calls it, when not its title.
  var spoken: String?
  /// Seldom used: behind the menu's More when the menu is long (`MenuBuilder.items(for:on:)`).
  var rare = false
  var action: Action
}

/// The screens of a long menu: the frequent actions, and the rest a More away.
enum MenuScreen: Hashable {
  case first, more
}

/**
 * The entries of each menu, in the iPhone app's words and glyphs (`trackActionList.ts`,
 * `albumActions.ts`, `collectionMenu.ts`). Only what can be done now is offered: offline, what
 * needs the server is left out; gray songs can only be hearted, blocked and opened.
 */
@MainActor
struct MenuBuilder {
  let app: AppModel
  /// Where the sound goes now (the menu's first row on Now Playing).
  var output: (name: String, symbol: String)?
  /// What is in the Library and whether it is pinned (`AppModel.menuPins(for:albumInLibrary:)`),
  /// for menus whose screen does not say.
  var pins: [String: Bool] = [:]

  /// A first screen longer than this puts its rare entries behind More, as Apple's watch apps nest.
  static let firstScreenLimit = 8

  /**
   * The entries of one screen of the menu. A long menu keeps its frequent actions on the first
   * screen and ends it with More, which opens the rare ones (Share, Block song, Similar songs, the
   * sleep timer…); a short one shows everything at once.
   */
  func items(for subject: MenuSubject, on screen: MenuScreen = .first) -> [MenuItem] {
    let all = allItems(for: subject)
    let rare = all.filter(\.rare)
    guard rare.count >= 2, all.count > Self.firstScreenLimit else { return screen == .first ? all : [] }
    switch screen {
    case .first:
      var more = MenuItem(id: "more", title: "More", subtitle: Self.summary(of: rare), symbol: "ellipsis.circle", action: .step(.more(subject)))
      more.startsGroup = true
      return Self.keeping(all) { !$0.rare } + [more]
    case .more:
      var items = Self.keeping(all) { $0.rare }
      if !items.isEmpty { items[0].startsGroup = false }
      return items
    }
  }

  /// The line under More: what it holds, as far as one line goes ("Start radio, share, block song").
  private static func summary(of items: [MenuItem]) -> String {
    let names = items.map(\.title)
    guard let first = names.first else { return "" }
    return ([first] + names.dropFirst().map { $0.prefix(1).lowercased() + $0.dropFirst() }).joined(separator: ", ")
  }

  /// The entries that pass, each group still starting where its first entry was left out.
  private static func keeping(_ items: [MenuItem], _ keep: (MenuItem) -> Bool) -> [MenuItem] {
    var kept: [MenuItem] = []
    var gap = false
    for var item in items {
      gap = gap || item.startsGroup
      guard keep(item) else { continue }
      item.startsGroup = gap
      gap = false
      kept.append(item)
    }
    return kept
  }

  private func allItems(for subject: MenuSubject) -> [MenuItem] {
    switch subject {
    case .nowPlaying: nowPlayingItems()
    case .track(let track, let shownOn): trackItems(track, shownOn: shownOn, isCurrent: false)
    case .album(let album, let pinned): grouped(albumItems(album, pinned: pinned))
    case .playlist(let playlist, let pinned): grouped(playlistItems(playlist, pinned: pinned))
    case .mix(let mix): grouped(mixItems(mix))
    case .artist(let artist, let pinned): grouped(artistItems(artist, pinned: pinned))
    case .liked(let pinned): grouped(likedItems(pinned: pinned))
    }
  }

  /// A list's menu in groups: playing it first, then the rest, then where to go, then the rare ones.
  private func grouped(_ items: [MenuItem]) -> [MenuItem] {
    let playing: Set = ["play", "shuffle", "next", "last"]
    var items = items
    for index in items.indices.dropFirst() {
      let afterPlaying = playing.contains(items[index - 1].id) && !playing.contains(items[index].id)
      let firstPlace = items[index].id.hasPrefix("artist-") && !items[index - 1].id.hasPrefix("artist-")
      let firstRare = items[index].rare && !items[index - 1].rare
      if afterPlaying || firstPlace || firstRare { items[index].startsGroup = true }
    }
    return items
  }

  private var online: Bool { !app.isOffline }

  // MARK: Now Playing

  /// Where it plays, Up next and the lyrics; then the song's actions, the frequent ones first.
  private func nowPlayingItems() -> [MenuItem] {
    var items: [MenuItem] = []
    let output = output ?? (name: DeviceIdentity.localName, symbol: "applewatch")
    items.append(MenuItem(id: "output", title: app.playingNow ? "Playing on" : "Paused on", subtitle: output.name, symbol: output.symbol, spoken: "Playback device", action: .page(.devices)))
    let current = app.snapshot.session.current.flatMap { app.summary(of: $0) }
    if let current, current.hasLyrics != false {
      items.append(MenuItem(id: "lyrics", title: "Lyrics", symbol: "quote.bubble", action: .page(.lyrics)))
    }
    // Up next is the page under the player (a swipe up): here it is only a rare way there.
    let queue = MenuItem(id: "queue", title: "Up next", symbol: "list.bullet", rare: true, action: .page(.queue))
    guard let current else { return items + [queue] }
    var pin: MenuItem?
    // Songs are not pinned; the album they are on is, when it is in the Library.
    if let album = current.album, let pinned = pins[Self.pinKey(.album, album.id)], online {
      pin = MenuItem(id: "pin", title: pinned ? "Unpin album" : "Pin album", subtitle: album.title, symbol: pinned ? "pin.slash" : "pin", rare: true, action: .run {
        if await app.setPinned(.album, album.id, !pinned) {
          app.notice = Notice(pinned ? "Unpinned" : "Pinned to the top", kind: .success, symbol: pinned ? "pin.slash" : "pin.fill")
        }
      })
    }
    var song = trackItems(current, shownOn: MenuSubject.ShownOn(), isCurrent: true, pin: pin)
    // Up next leads the rare ones, in a group of its own.
    if let index = song.firstIndex(where: \.rare) {
      var first = song[index]
      first.startsGroup = true
      song[index] = first
      song.insert(queue, at: index)
    } else {
      song.append(queue)
    }
    return items + song
  }

  // MARK: Songs

  /**
   * A song's actions in groups, most used first: from a list, Play next, Add to queue and the
   * heart (on Now Playing, the heart, Add to playlist and Download); then the rest, where to
   * go, and Block last.
   */
  private func trackItems(_ track: TrackSummary, shownOn: MenuSubject.ShownOn, isCurrent: Bool, pin: MenuItem? = nil) -> [MenuItem] {
    let playable = app.canPlay(track)
    let available = online && playable
    var frequent: [MenuItem] = []
    var more: [MenuItem] = []
    var places: [MenuItem] = []
    var last: [MenuItem] = []
    if let list = shownOn.continueList, playable, !isCurrent, app.isPlayingElsewhere(track, in: list.context) {
      frequent.append(MenuItem(id: "continue", title: "Continue from here", symbol: "arrow.turn.down.right", action: .run { app.continueFrom(list) }))
    }
    if playable && !isCurrent {
      frequent.append(MenuItem(id: "next", title: "Play next", symbol: "text.line.first.and.arrowtriangle.forward", action: .run { app.playNext([track]) }))
      frequent.append(MenuItem(id: "last", title: "Add to queue", symbol: "text.line.last.and.arrowtriangle.forward", action: .run { app.addToQueue([track]) }))
    }
    frequent.append(heart(.track, track.id, liked: app.liked(track)))
    var playlistAndDownload: [MenuItem] = []
    if available {
      playlistAndDownload.append(MenuItem(id: "playlist", title: "Add to playlist", symbol: "text.badge.plus", action: .step(.addToPlaylist(.tracks([track])))))
    }
    if app.downloads.progress(.track, track.id) != nil {
      playlistAndDownload.append(MenuItem(id: "download", title: "Remove download", symbol: "trash", destructive: true, action: .run {
        app.removeDownload(.track, track.id)
        app.notice = Notice("Download removed", kind: .success, symbol: "trash")
      }))
    } else if available && app.downloadState(of: track) == .none {
      playlistAndDownload.append(MenuItem(id: "download", title: "Download", symbol: "arrow.down.circle", action: .run { await app.download(.track, track.id, title: track.title) }))
    }
    // On Now Playing they join the first group; from a list, Play next and Add to queue lead it.
    if isCurrent { frequent += playlistAndDownload } else { more += playlistAndDownload }
    if available {
      more.append(MenuItem(id: "radio", title: "Start radio", symbol: "dot.radiowaves.left.and.right", rare: true, action: .run {
        app.notice = Notice("Starting radio…", kind: .info, symbol: "dot.radiowaves.left.and.right")
        await app.startRadio(.track(track.id))
      }))
      more.append(MenuItem(id: "similar", title: "Similar songs", symbol: "waveform", rare: true, action: .open(.browse(.similarSongs(.track, track.id)))))
    }
    if isCurrent && app.snapshot.canSetSleepTimer {
      // A running timer stays on the first screen, with the time it has left.
      let running = app.snapshot.session.sleepTimer != nil
      more.append(MenuItem(id: "sleep", title: "Sleep timer", subtitle: app.sleepTimerText(), symbol: running ? "moon.zzz.fill" : "moon.zzz", rare: !running, action: .step(.sleepTimer)))
    }
    if let pin { more.append(pin) }
    if online {
      let share = ShareRequest(kind: .track, id: track.id, albumId: track.album?.id, title: track.title, subtitle: track.artistCredit, artwork: track.album?.artwork)
      more.append(MenuItem(id: "share", title: "Share", symbol: "square.and.arrow.up", rare: true, action: .step(.share(share))))
    }
    if let album = track.album, album.id != shownOn.albumId {
      places.append(MenuItem(id: "album", title: "Go to album", subtitle: album.title, symbol: "square.stack", action: .open(.album(album.id))))
    }
    for artist in track.artists where artist.id != shownOn.artistId {
      places.append(MenuItem(id: "artist-\(artist.id)", title: "Go to artist", subtitle: artist.name, symbol: "music.mic", action: .open(.artist(artist.id))))
    }
    if online {
      let blocked = track.blocked
      last.append(MenuItem(id: "block", title: blocked ? "Unblock song" : "Block song", symbol: "nosign", destructive: !blocked, rare: true, action: .run {
        if await app.setBlocked(track, !blocked) {
          app.notice = Notice(blocked ? "Song unblocked" : "Song blocked", kind: .success, symbol: "nosign")
          Haptics.success()
          if !blocked, app.snapshot.session.current?.trackId == track.id { app.next() }
        }
      }))
    }
    // Each group after the first starts with a gap; on Now Playing the song's first one does too.
    var items: [MenuItem] = []
    for group in [frequent, more, places, last] where !group.isEmpty {
      var group = group
      group[0].startsGroup = isCurrent || !items.isEmpty
      items += group
    }
    return items
  }

  /// Save to library / Remove from library: Squirmy's one heart.
  private func heart(_ type: LikeEntityType, _ id: String, liked: Bool) -> MenuItem {
    MenuItem(id: "heart", title: liked ? "Remove from library" : "Save to library", symbol: liked ? "heart.slash" : "heart",
      short: liked ? ("Remove", "from library") : ("Save", "to library"), action: .run {
      if await app.setLiked(type, id, !liked) {
        app.notice = liked
          ? Notice("Removed from library", kind: .success, symbol: "heart.slash", short: "Removed")
          : Notice("Saved to library", kind: .success, symbol: "heart.fill", short: "Saved")
      }
    })
  }

  // MARK: Collections

  /// Play, Shuffle, Play next and Add to queue for a list of songs, loading them when chosen.
  private func playItems(_ load: @escaping @MainActor () async -> (tracks: [TrackSummary], context: PlaybackContext)?, offlineOK: Bool) -> [MenuItem] {
    guard online || offlineOK else { return [] }
    return [
      MenuItem(id: "play", title: "Play", symbol: "play.fill", action: .run {
        if let list = await load() { app.play(list.tracks, context: list.context) }
      }),
      MenuItem(id: "shuffle", title: "Shuffle", symbol: "shuffle", action: .run {
        if let list = await load() { app.play(list.tracks, context: list.context, shuffle: true) }
      }),
      MenuItem(id: "next", title: "Play next", symbol: "text.line.first.and.arrowtriangle.forward", action: .run {
        if let list = await load() { app.playNext(list.tracks) }
      }),
      MenuItem(id: "last", title: "Add to queue", symbol: "text.line.last.and.arrowtriangle.forward", action: .run {
        if let list = await load() { app.addToQueue(list.tracks) }
      }),
    ]
  }

  private func downloadItem(_ kind: DownloadKind, _ id: String, title: String) -> MenuItem? {
    switch app.downloadState(kind, id) {
    case .none:
      guard online else { return nil }
      return MenuItem(id: "download", title: "Download", symbol: "arrow.down.circle", action: .run { await app.download(kind, id, title: title) })
    case .done, .failed:
      return MenuItem(id: "download", title: "Remove download", symbol: "trash", destructive: true, action: .run {
        app.removeDownload(kind, id)
        app.notice = Notice("Download removed", kind: .success, symbol: "trash")
      })
    case .waiting, .downloading:
      return MenuItem(id: "download", title: "Cancel download", symbol: "xmark.circle", action: .run { app.removeDownload(kind, id) })
    }
  }

  nonisolated static func pinKey(_ kind: LibraryPinKind, _ id: String) -> String { "\(kind.rawValue):\(id)" }

  private func pinItem(_ kind: LibraryPinKind, _ id: String, pinned: Bool?) -> MenuItem? {
    guard let pinned = pinned ?? pins[Self.pinKey(kind, id)], online else { return nil }
    return MenuItem(id: "pin", title: pinned ? "Unpin" : "Pin to top", symbol: pinned ? "pin.slash" : "pin", action: .run {
      if await app.setPinned(kind, id, !pinned) {
        app.notice = Notice(pinned ? "Unpinned" : "Pinned to the top", kind: .success, symbol: pinned ? "pin.slash" : "pin.fill")
      }
    })
  }

  private func albumItems(_ album: AlbumSummary, pinned: Bool?) -> [MenuItem] {
    let downloaded = app.downloadState(.album, album.id) == .done
    var items = playItems({
      guard let detail = await app.fetch(.album(album.id)) else { return nil }
      return (detail.tracks, .album(detail.summary))
    }, offlineOK: downloaded)
    if let liked = app.liked(.album, album.id, loaded: album.liked) { items.append(heart(.album, album.id, liked: liked)) }
    if online {
      items.append(MenuItem(id: "playlist", title: "Add to playlist", symbol: "text.badge.plus", action: .step(.addToPlaylist(.album(album.id)))))
    }
    if let item = downloadItem(.album, album.id, title: album.title) { items.append(item) }
    for artist in album.artists {
      items.append(MenuItem(id: "artist-\(artist.id)", title: "Go to artist", subtitle: artist.name, symbol: "music.mic", action: .open(.artist(artist.id))))
    }
    if var item = pinItem(.album, album.id, pinned: pinned) {
      item.rare = true
      items.append(item)
    }
    if online && !album.isFaded(app) {
      items.append(MenuItem(id: "similar", title: "Similar songs", symbol: "waveform", rare: true, action: .open(.browse(.similarSongs(.album, album.id)))))
    }
    if online {
      items.append(MenuItem(id: "share", title: "Share", symbol: "square.and.arrow.up", rare: true, action: .step(.share(ShareRequest(kind: .album, id: album.id, title: album.title, subtitle: album.artistCredit, artwork: album.artwork)))))
    }
    return items
  }

  private func playlistItems(_ playlist: PlaylistSummary, pinned: Bool?) -> [MenuItem] {
    let downloaded = app.downloadState(.playlist, playlist.id) == .done
    var items = playItems({
      guard let detail = await app.fetch(.playlist(playlist.id)) else { return nil }
      return (detail.tracks, .playlist(detail.summary))
    }, offlineOK: downloaded)
    if let item = downloadItem(.playlist, playlist.id, title: playlist.name) { items.append(item) }
    if let item = pinItem(.playlist, playlist.id, pinned: pinned) { items.append(item) }
    if online && playlist.isPublic {
      items.append(MenuItem(id: "share", title: "Share", symbol: "square.and.arrow.up", action: .step(.share(ShareRequest(kind: .playlist, id: playlist.id, title: playlist.name, subtitle: playlist.ownerName, artwork: playlist.artworks.first)))))
    }
    return items
  }

  private func mixItems(_ mix: MixSummary) -> [MenuItem] {
    let downloaded = app.downloadState(.mix, mix.id) == .done
    var items = playItems({
      guard let detail = await app.fetch(.mix(mix.id)) else { return nil }
      return (detail.tracks, .mix(detail.summary))
    }, offlineOK: downloaded)
    if let item = downloadItem(.mix, mix.id, title: mix.name) { items.append(item) }
    return items
  }

  private func artistItems(_ artist: ArtistSummary, pinned: Bool?) -> [MenuItem] {
    var items: [MenuItem] = []
    if online && !artist.blocked {
      items.append(MenuItem(id: "radio", title: "Start radio", symbol: "dot.radiowaves.left.and.right", action: .run {
        app.notice = Notice("Starting radio…", kind: .info, symbol: "dot.radiowaves.left.and.right")
        await app.startRadio(.artist(artist.id))
      }))
    }
    if let liked = app.liked(.artist, artist.id, loaded: artist.liked) { items.append(heart(.artist, artist.id, liked: liked)) }
    if let item = pinItem(.artist, artist.id, pinned: pinned) { items.append(item) }
    items.append(MenuItem(id: "open", title: "Go to artist", symbol: "music.mic", action: .open(.artist(artist.id))))
    return items
  }

  private func likedItems(pinned: Bool?) -> [MenuItem] {
    let downloaded = app.downloadState(.liked, likedSongsId) == .done
    var items = playItems({
      guard let page = await app.fetch(.likedTracks(limit: 500)) else { return nil }
      return (page.items, .liked)
    }, offlineOK: downloaded)
    if let item = downloadItem(.liked, likedSongsId, title: "Liked Songs") { items.append(item) }
    if let item = pinItem(.liked, likedSongsId, pinned: pinned) { items.append(item) }
    return items
  }
}

/**
 * What a menu knows of the Library's pins. The first page of the Library's All starts with every
 * pin whatever its limit, so once that page has answered `pinned` is whole; `members` are the
 * other items it holds. An item further down the Library is a member too: the menu learns that
 * from the item itself (`AppModel.menuPins(for:albumInLibrary:)`).
 */
struct LibraryPinBook: Equatable {
  var pinned: Set<String> = []
  var members: Set<String> = []

  init(_ items: [LibraryItem]) {
    for item in items {
      let key = MenuBuilder.pinKey(item.pinTarget.kind, item.pinTarget.id)
      if item.pinned { pinned.insert(key) } else { members.insert(key) }
    }
  }

  /// `MenuBuilder.pinKey` → pinned, for every item it knows is in the Library.
  func pins(adding member: String? = nil) -> [String: Bool] {
    var pins = Dictionary(uniqueKeysWithValues: members.map { ($0, false) })
    for key in pinned { pins[key] = true }
    if let member, pins[member] == nil { pins[member] = false }
    return pins
  }

  /// After this watch pinned or unpinned an item, before the server's page says so.
  mutating func set(_ key: String, pinned isPinned: Bool) {
    if isPinned { pinned.insert(key); members.remove(key) } else { pinned.remove(key); members.insert(key) }
  }
}

extension AppModel {
  /**
   * Reads the Library's first page (the kept copy, then the server's) into `pinBook`, which
   * menus show Pin or Unpin from at once. It shares the Library screen's cached page and says
   * nothing (no toast) when it cannot load.
   */
  func refreshPinBook() async {
    guard !isOffline, cache != nil else { return }
    do {
      for try await page in load(LibraryView.endpoint) { pinBook = LibraryPinBook(page.value.items) }
    } catch {}
  }

  /**
   * What a menu about `subject` offers to pin or unpin, as `MenuBuilder.pinKey` → pinned: nothing
   * until the pins are known. The subject itself is added when it is in the Library although the
   * first page does not hold it: a playlist the user sees and Liked Songs always are, an artist
   * says so, and an album's page says so (`albumInLibrary`).
   */
  func menuPins(for subject: MenuSubject, albumInLibrary: Bool?) -> [String: Bool] {
    guard let pinBook, !isOffline else { return [:] }
    let member: String? = switch subject {
    case .playlist(let playlist, nil): MenuBuilder.pinKey(.playlist, playlist.id)
    case .liked(nil): MenuBuilder.pinKey(.liked, likedSongsId)
    case .artist(let artist, nil) where artist.inLibrary || artist.liked == true: MenuBuilder.pinKey(.artist, artist.id)
    case .album(let album, nil) where album.liked == true || albumInLibrary == true: MenuBuilder.pinKey(.album, album.id)
    case .nowPlaying where albumInLibrary == true: menuAlbumId(subject).map { MenuBuilder.pinKey(.album, $0) }
    default: nil
    }
    return pinBook.pins(adding: member)
  }

  /// The album whose pin a menu offers: the album's own, or the playing song's on Now Playing.
  func menuAlbumId(_ subject: MenuSubject) -> String? {
    switch subject {
    case .album(let album, nil): album.id
    case .nowPlaying: snapshot.session.current.flatMap { summary(of: $0) }?.album?.id
    default: nil
    }
  }

  /// Whether an album is in the Library, from its page (the kept copy first); nil when unknown.
  func albumInLibrary(_ id: String) async -> Bool? {
    guard cache != nil else { return nil }
    var found: Bool?
    do {
      for try await page in load(.album(id), maxAge: 300) {
        found = page.value.library != nil || page.value.liked
        break
      }
    } catch {}
    return found
  }

  /// A song's heart as the watch knows it now (the track store has the latest).
  func liked(_ track: TrackSummary) -> Bool {
    tracks?.peek(track.id, track.album?.id)?.liked ?? track.liked
  }

  /// An album's or artist's heart as the watch knows it now: a change made here
  /// since the page that opened the menu loaded, else what the page has.
  func liked(_ type: LikeEntityType, _ id: String, loaded: Bool?) -> Bool? {
    likeChanges["\(type.rawValue):\(id)"] ?? loaded
  }
}
