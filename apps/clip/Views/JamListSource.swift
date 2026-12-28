import SwiftUI

extension MenuEntry {
  static var similar: Self { .action("similar", "Similar Songs", "waveform") }
  static func action(_ id: String, _ title: String, _ icon: String, subtitle: String? = nil, destructive: Bool = false) -> Self {
    Self(id: id, title: title, subtitle: subtitle, icon: icon, destructive: destructive,
         checked: nil, children: nil, inline: nil, row: nil, compact: nil, label: nil)
  }

  static func group(_ id: String, _ children: [Self], compactLibrary: Bool = true) -> Self {
    let symbols = children.allSatisfy { $0.icon != nil && $0.children == nil && $0.icon != "exclamationmark.circle" }
    // Keep short library sections labelled, including the host's name.
    let compact = compactLibrary && id == "library" && (3...4).contains(children.count) && symbols
    let row = compact || (id == "play" && (2...3).contains(children.count) && symbols)
    return Self(id: "section:\(id)", title: "", subtitle: nil, icon: nil, destructive: nil,
                checked: nil, children: children, inline: true, row: row, compact: compact, label: nil)
  }

  // Same grouping, order and playback row as src/native/menuEntries.ts.
  static func sections(play: [Self], library: [Self], links: [Self], edit: [Self] = [], compactLibrary: Bool = true) -> [Self] {
    let groups = [("play", play), ("library", library), ("goTo", links),
                  ("edit", edit.filter { $0.destructive != true }),
                  ("destructive", edit.filter { $0.destructive == true })].filter { !$0.1.isEmpty }
    if groups.count <= 1 { return groups.first?.1 ?? [] }
    return groups.map { .group($0.0, $0.1, compactLibrary: compactLibrary) }
  }

  static var next: Self { .action("next", "Play Next", "text.line.first.and.arrowtriangle.forward") }
  static var last: Self { .action("last", "Add to Queue", "text.line.last.and.arrowtriangle.forward") }
  static var playlist: Self { .action("playlist", "Add to Playlist", "text.badge.plus") }

  static func queued(_ row: JamUpcomingEntry) -> [Self] {
    var actions = [Self.action("play", "Play", "play.fill")]
    if row.canPromote { actions.append(.next) }
    if row.canAppend {
      actions.append(row.list == .manual ? .action("end", "Move to end", "text.line.last.and.arrowtriangle.forward") : .last)
    }
    return actions
  }

  static func artists(_ artists: [ArtistRef], excluding: String? = nil) -> [Self] {
    artists.filter { $0.id != excluding }.map { artist in
      .action("artist:\(artist.id)", artists.count > 1 ? "Go to \(artist.name)" : "Go to Artist", "music.mic")
    }
  }
}

/// Observe the same stores as the remote player. Each menu is built when it
/// opens, and actions use the latest host permissions and playback state.
@MainActor
struct JamListSource: DynamicProperty {
  @EnvironmentObject var client: JamClient
  @EnvironmentObject private var hearts: JamHeartStore
  @Environment(\.openJamRoute) private var route
  @Environment(\.dynamicTypeSize) var type
  @Environment(\.displayScale) var displayScale
  /// Only opening or playing a result adds it to Search's local history.
  /// Other actions can still dismiss the field through the list's onSelect.
  var openedFromSearch: ((JamResult) -> Void)?
  /// Only the artist's own page omits its artist link. See All is a new page.
  var artistPage: String?

  func open(_ page: JamPage) {
    route(JamRoute(page: page))
  }

  func openTile(_ item: LibraryItem, zoom: JamPageZoom?) {
    route(JamRoute(item: item, revision: client.libraryRevision, zoom: zoom))
  }

  func heart(_ item: JamSave) -> HeartSpec? {
    guard let editable = client.live?.allowLibraryEdits else { return nil }
    let state = hearts.button(item, editable: client.canEditLibrary, library: client.hostLibrary)
    // In View-Only mode hide unsaved outline hearts while keeping saved filled hearts visible.
    guard editable || state.selected else { return nil }
    return HeartSpec(icon: state.icon, label: state.label, selected: state.selected,
                     tone: state.tone, disabled: !client.canEditLibrary)
  }

  func saveEntry(_ item: JamSave) -> MenuEntry {
    let state = hearts.button(item, editable: client.canEditLibrary, library: client.hostLibrary)
    let id = state.selected ? "unlike" : "like"
    if state.failed {
      let title = state.selected ? "Couldn’t remove from library. Try again" : "Couldn’t save to library. Try again"
      return .action(id, title, "exclamationmark.circle", subtitle: client.hostLibrary)
    }
    return .action(id, state.selected ? "Remove from Library" : "Save to Library",
                   state.selected ? "heart.slash" : "heart", subtitle: client.hostLibrary)
  }

  func save(_ item: JamSave, action: String) {
    guard client.canEditLibrary else { return }
    // A second participant may already have carried out the menu command.
    if action != "heart", hearts.liked(item) == (action == "like") { return }
    UISelectionFeedbackGenerator().selectionChanged()
    client.toggle(item)
  }
}

/// Keep the full selection (including unavailable and repeated tracks) for
/// playback. Only the displayed disc or search run has rows in this section.
@MainActor
struct JamSongSection {
  let source: JamListSource
  let selection: JamSelection
  let section: String
  let indices: [Int]
  let ids: [String]
  let numbers: [Int]?
  let albumCredit: String?
  let mixed: Bool
  let remove: ((Int) -> Void)?
  let extraActions: ((Int) -> [MenuEntry])?
  let onExtraAction: ((Int, String) -> Void)?
  let onSelect: ((Int) -> Void)?
  let queued: Bool
  let remaining: JamSongPages?

  func row(_ position: Int) -> JamSong {
    JamSong(group: self, index: indices[position], number: numbers?[position], entryID: queued ? ids[position] : nil)
  }
}

@MainActor
struct JamSong {
  let group: JamSongSection
  let index: Int
  let number: Int?
  let entryID: String?

  private var source: JamListSource { group.source }
  private var client: JamClient { source.client }
  private var selection: JamSelection { group.selection }
  private var track: TrackSummary { selection.tracks[index] }
  private var currentEntry: QueueEntry? { entryID == nil ? client.live?.currentEntry(for: track.id) : nil }
  private var current: Bool { currentEntry != nil }
  private var queued: JamUpcomingEntry? { entryID.flatMap { client.live?.upcoming($0) } }
  private var libraryTrack: TrackSummary? {
    entryID == nil ? track : queued.flatMap { client.summary($0.entry) }
  }
  private var elsewhere: Bool { selection.isOtherList(than: client.live?.state.context) }
  private var canContinue: Bool { current && elsewhere && track.playableInJam }
  private var canRemove: Bool { group.remove != nil && client.canEditLibrary }
  private var album: AlbumRef? {
    selection.context.type == .album && track.album?.id == selection.context.id ? nil : track.album
  }
  private var opensUnavailable: Bool { source.openedFromSearch != nil && album != nil }

  var item: ItemContent { item(enabled: true) }

  func item(enabled: Bool) -> ItemContent {
    let playable = track.playableInJam
    let state = client.live?.state
    let indicator = state?.current?.state == .preparing ? "loading" : state?.playing == true && state?.stalled == false ? "playing" : "paused"
    let credit = (group.mixed ? "Song · " : "") + track.artistCredit
    let metadata = libraryTrack
    let editLabel = metadata == nil ? "queued song \(index + 1)" : "\(track.title) by \(track.artistCredit)"
    var label = (playable ? current && !elsewhere ? "Restart " : "Play " : "") + editLabel
    if track.explicit == true { label += ", Explicit" }
    if number != nil, track.durationMs > 0 {
      label += ", " + Duration.milliseconds(track.durationMs).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
    }
    if !playable { label += ", Unavailable" + (opensUnavailable ? ". Opens its album" : "") }
    var trailing: [String] = []
    if canRemove { trailing.append("remove") }
    let row = queued
    if playable && !current && row?.canPromote != false { trailing.append("next") }
    let leading = playable && row?.canAppend != false ? [row?.list == .manual ? "end" : "last"] : nil
    var heart = metadata.flatMap { source.heart(.track($0)) }
    if !enabled { heart?.disabled = true }
    return ItemContent(kind: "song", menu: enabled && (playable || !entries.isEmpty), song: SongContent(
      title: track.title, explicit: track.explicit,
      detail: track.artistCredit == group.albumCredit || credit.isEmpty ? nil : credit,
      mark: nil, number: number.map(String.init),
      cover: number == nil ? client.artworkAPI.cover(track.album?.artwork, size: JamBrowseLayout.artworkSize(42, scale: source.displayScale)) : nil,
      state: current ? indicator : nil, unavailable: !playable,
      heart: heart,
      continueLabel: enabled && canContinue ? "Continue from here" : nil, label: label,
      editLabel: editLabel, menuLabel: "More options for \(metadata?.title ?? editLabel)",
      leading: enabled ? leading : nil, trailing: enabled ? trailing : [], separator: nil))
  }

  var entries: [MenuEntry] {
    var play: [MenuEntry] = [], library: [MenuEntry] = [], links: [MenuEntry] = [], edit: [MenuEntry] = []
    if let queued, queued.canPlay(track) {
      play = MenuEntry.queued(queued)
    } else if entryID == nil && track.playableInJam {
      if canContinue { play.append(.action("continue", "Continue from Here", "arrow.turn.down.right")) }
      if !current {
        play.append(.action("playNow", "Play", "play.fill"))
        play.append(.next)
      } else if client.live?.state.playing == false {
        play.append(.action("resume", "Play", "play.fill"))
      }
      play.append(.last)
    }
    if client.canEditLibrary, let metadata = libraryTrack {
      library.append(source.saveEntry(.track(metadata)))
      if track.playableInJam { library.append(.playlist) }
      edit = group.extraActions?(index) ?? []
      if canRemove { edit.append(.action("remove", "Remove from Playlist", "minus.circle", destructive: true)) }
    }
    if client.canSuggest && track.canSeedSimilar { links.append(.similar) }
    if album != nil { links.append(.action("album", "Go to Album", "square.stack")) }
    links += MenuEntry.artists(track.artists, excluding: source.artistPage)
    if !track.credits.isEmpty { links.append(.action("credits", "Credits", "person.2")) }
    if current { links.append(.action("info", "Track Info", "info.circle")) }
    return MenuEntry.sections(play: play, library: library, links: links, edit: edit)
  }

  func perform(_ action: String) {
    switch action {
    case "playNow":
      // A menu plays just this song and keeps the queue. A row tap starts its list.
      guard entryID == nil, track.playableInJam, !current else { return }
      group.onSelect?(index)
      client.replay(track)
    case "play" where !track.playableInJam, "album":
      guard let album, action == "album" || opensUnavailable else { return }
      group.onSelect?(index)
      if action == "play" { source.openedFromSearch?(.track(track)) }
      source.open(.album(album.id))
    case "play", "continue":
      guard action == "play" || canContinue else { return }
      group.onSelect?(index)
      if let entryID {
        client.playQueued(entryID)
      } else if let currentEntry, !elsewhere {
        client.playCurrent(currentEntry, restart: true)
      } else {
        if action == "play" && selection.context.type != .search && selection.context != .jamSongs && !selection.windowed {
          UISelectionFeedbackGenerator().selectionChanged()
        }
        source.openedFromSearch?(.track(track))
        client.playRow(selection, at: index, continuing: action == "continue", remaining: group.remaining)
      }
    case "credits":
      if !track.credits.isEmpty { client.trackSheet = .credits(track) }
    case "info":
      if current { client.trackSheet = .info }
    case "similar":
      if client.canSuggest && track.canSeedSimilar {
        group.onSelect?(index)
        source.open(.similar(.track(track.id)))
      }
    case "resume":
      if let currentEntry { client.playCurrent(currentEntry, restart: false) }
    case "next", "last", "end":
      if let entryID {
        guard let row = queued, row.canPlay(libraryTrack), action != "end" || row.list == .manual else { return }
        let placement: EnqueuePlacement = action == "next" ? .next : .last
        let accepted = client.connected && (placement == .next ? row.canPromote : row.canAppend && (row.list == .manual || client.canEnqueue(1)))
        client.queue(entryID, placement: placement)
        if accepted {
          if placement == .last && row.list != .manual {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
          } else {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
          }
        }
        return
      }
      guard track.playableInJam, action == "last" || !current else { return }
      group.onSelect?(index)
      client.enqueueWithFeedback([.init(track: track)], placement: action == "next" ? .next : .last, songs: [track])
    case "heart", "like", "unlike":
      if let metadata = libraryTrack { source.save(.track(metadata), action: action) }
    case "playlist":
      guard client.canEditLibrary, track.playableInJam, let metadata = libraryTrack else { return }
      client.playlistPicker = JamPlaylistPicker(tracks: [metadata])
    case "remove":
      if canRemove { group.remove?(index) }
    default:
      if let artist = track.artists.first(where: { action == "artist:\($0.id)" && $0.id != source.artistPage }) {
        group.onSelect?(index)
        source.open(.artist(artist.id))
      } else if client.canEditLibrary {
        group.onExtraAction?(index, action)
      }
    }
  }
}

@MainActor
struct JamTile {
  let source: JamListSource
  let item: LibraryItem
  let canPin: Bool
  let excludingArtist: String?
  let onSelect: (() -> Void)?

  private var client: JamClient { source.client }
  private var save: JamSave? {
    switch item {
    case .album(let album, _, _): album.liked != nil ? .album(album) : nil
    case .artist(let artist, _, _): .artist(artist)
    case .mix(let mix, _, _): mix.custom ? nil : .mix(mix)
    default: nil
    }
  }

  private var canPlay: Bool {
    switch item {
    case .album(let album, _, _): album.availability != .none
    case .artist(let artist, _, _): !artist.blocked
    case .playlist(let playlist, _, _): playlist.trackCount > 0
    case .mix(let mix, _, _): mix.trackCount > 0
    case .liked: true
    }
  }

  private var similarSeed: JamSimilarSeed? {
    guard client.canSuggest, canPlay else { return nil }
    switch item {
    case .album(let album, _, _) where album.availability != .onDemand: return .album(album.id)
    case .artist(let artist, _, _) where source.openedFromSearch == nil && artist.inLibrary: return .artist(artist.id)
    default: return nil
    }
  }

  var hasMenu: Bool {
    if source.openedFromSearch != nil, case .artist(let artist, _, _) = item {
      return client.canEditLibrary && artist.liked != nil
    }
    return canPlay || !entries.isEmpty
  }

  var entries: [MenuEntry] {
    // In Search only albums offer playback. Artists have their heart and
    // playlists and mixes open their pages, as in SearchScreen.menuFor.
    let search = source.openedFromSearch != nil
    let open = MenuEntry.action("searchOpen", "Open", "music.note.list")
    if search {
      switch item {
      case .artist(let artist, _, _):
        return client.canEditLibrary && artist.liked != nil ? [source.saveEntry(.artist(artist))] : []
      case .playlist, .liked, .mix: return [open]
      case .album: break
      }
    }
    var play: [MenuEntry] = [], library: [MenuEntry] = [], links: [MenuEntry] = []
    if canPlay {
      play = [.action("play", "Play", "play.fill"), .action("shuffle", "Shuffle", "shuffle"), .next, .last]
    }
    if client.canEditLibrary {
      if canPlay {
        if case .album(let album, _, _) = item, album.trackCount <= 1_000 {
          library.append(.playlist)
        }
        if case .mix(let mix, _, _) = item, (1...1_000).contains(mix.trackCount) {
          library.append(.action("playlist", "Save as Playlist", "text.badge.plus"))
        }
      }
      // Collection tiles have a pin and a separate heart on their page.
      // Search rows include the heart action directly in the menu.
      if search, let save { library.append(source.saveEntry(save)) }
      if canPin { library.append(.action(item.pinned ? "unpin" : "pin", item.pinned ? "Unpin" : "Pin to Top", item.pinned ? "pin.slash" : "pin")) }
    }
    if similarSeed != nil { links.append(.similar) }
    if case .album(let album, _, _) = item {
      links += MenuEntry.artists(album.artists, excluding: excludingArtist)
    }
    let menu = MenuEntry.sections(play: play, library: library, links: links, compactLibrary: false)
    return search && menu.isEmpty ? [open] : menu
  }

  func perform(_ action: String, zoom: JamPageZoom? = nil) {
    switch action {
    case "pressIn":
      if case .album(let album, _, _) = item { client.prefetchAlbum(album.id) }
    case "open":
      onSelect?()
      if source.openedFromSearch != nil { UISelectionFeedbackGenerator().selectionChanged() }
      source.openedFromSearch?(JamResult(opening: item))
      source.openTile(item, zoom: zoom)
    case "searchOpen" where source.openedFromSearch != nil:
      onSelect?()
      source.openTile(item, zoom: nil)
    case "similar":
      if let similarSeed {
        onSelect?()
        source.open(.similar(similarSeed))
      }
    case "like", "unlike":
      if let save { source.save(save, action: action) }
    case "pin", "unpin":
      guard canPin, client.canEditLibrary, item.pinned != (action == "pin") else { return }
      UISelectionFeedbackGenerator().selectionChanged()
      Task { _ = await client.editLibrary { try await $0.pin(item, pinned: action == "pin") } }
    case "play", "next", "last", "shuffle":
      guard canPlay, let play = JamCollectionPlay(rawValue: action) else { return }
      onSelect?()
      if source.openedFromSearch != nil && !play.enqueue { UISelectionFeedbackGenerator().selectionChanged() }
      client.loadSelection(play.request(item.id), load: { _ in try await selection(enqueue: play.enqueue) }) { songs in
        play.perform(songs, client: client)
      }
    case "playlist":
      guard client.canEditLibrary, canPlay else { return }
      onSelect?()
      client.loadSelection(.playlist(item.id), load: { _ in try await selection() }) { songs in
        guard client.canEditLibrary else { return }
        guard songs.tracks.contains(where: \.playableInJam) else {
          client.notice = songs.tracks.isEmpty ? "No songs." : "No playable songs."
          return
        }
        guard songs.tracks.count <= 1_000 else {
          client.notice = "Add up to 1,000 songs at a time."
          return
        }
        switch item {
        case .album(let album, _, _):
          client.playlistPicker = JamPlaylistPicker(tracks: songs.tracks, album: album)
        case .mix(let mix, _, _):
          client.playlistPicker = JamPlaylistPicker(tracks: songs.tracks, newName: mix.name)
        default: break
        }
      }
    default:
      if case .album(let album, _, _) = item, let artist = album.artists.first(where: { action == "artist:\($0.id)" && $0.id != excludingArtist }) {
        onSelect?()
        source.open(.artist(artist.id))
      }
    }
  }

  private func selection(enqueue: Bool = false) async throws -> JamSelection {
    switch item {
    case .album(let album, _, _): return try await CatalogCollection.album(album).selection(client: client)
    case .artist(let artist, _, _): return try await CatalogCollection.artist(artist).selection(client: client)
    case .playlist(let playlist, _, _):
      let detail = try await client.api.playlist(playlist.id)
      return JamSelection(tracks: detail.items?.map(\.track) ?? [], context: .playlist(playlist))
    case .mix(let mix, _, _):
      let detail = try await client.api.mix(mix.id)
      return JamSelection(tracks: detail.tracks, context: .mix(mix))
    case .liked: return try await client.api.likedSelection(enqueue: enqueue)
    }
  }
}
