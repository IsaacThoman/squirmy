import SwiftUI

private struct ArtworkPage: EnvironmentKey {
  static let defaultValue = false
}

private struct PlayerCovering: EnvironmentKey {
  static let defaultValue = false
}

extension EnvironmentValues {
  var jamPlayerCovering: Bool {
    get { self[PlayerCovering.self] }
    set { self[PlayerCovering.self] = newValue }
  }

  var jamArtworkPage: Bool {
    get { self[ArtworkPage.self] }
    set { self[ArtworkPage.self] = newValue }
  }
}

/// Squirmy's artwork pages use monochrome ink over the same cover-derived
/// backdrop as Now Playing. Search uses the library palette.
struct CatalogInk: DynamicProperty {
  @Environment(\.jamArtworkPage) private var artwork
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast

  private var dark: Bool { scheme == .dark }
  private var increased: Bool { contrast == .increased }
  var text: Color { artwork ? (dark ? .white : .black) : .jamText }
  var muted: Color {
    guard artwork else { return .jamMuted }
    return text.opacity(increased ? (dark ? 0.88 : 0.82) : (dark ? 0.75 : 0.64))
  }
  var quiet: Color { increased || !artwork ? muted : text.opacity(dark ? 0.58 : 0.52) }
  var stroke: Color { text.opacity(increased ? (dark ? 0.36 : 0.3) : (dark ? 0.24 : 0.2)) }
}

struct JamHeart: View {
  let item: JamSave
  var size: CGFloat = 17
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var heartStore: JamHeartStore
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast

  var body: some View {
    let state = heartStore.button(item, editable: client.canEditLibrary, library: client.hostLibrary)
    let icon = Group {
      if state.failed {
        Image(systemName: state.icon).foregroundStyle(Color.jamDanger)
      } else if state.selected {
        Image(systemName: state.icon)
          .foregroundStyle(scheme == .dark ? Color(contrast == .increased ? RGB(221, 214, 255) : RGB(203, 193, 255)) : Color.jamAccent)
      } else {
        Image(systemName: state.icon)
      }
    }
    .font(.system(size: size))
    .frame(width: 44, height: 44)
    .contentShape(Rectangle())
    if client.canEditLibrary {
      Button {
        UISelectionFeedbackGenerator().selectionChanged()
        client.toggle(item)
      } label: { icon }
      .buttonStyle(.plain)
      .accessibilityLabel(state.label)
      .accessibilityAddTraits(state.selected ? .isSelected : [])
    } else if client.live?.allowLibraryEdits != nil, state.selected {
      icon.accessibilityLabel(state.label)
    }
  }
}

struct JamSaveActions: View {
  let item: JamSave
  var tracks: [TrackSummary] = []
  var album: AlbumSummary?
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var heartStore: JamHeartStore

  var body: some View {
    if client.canEditLibrary {
      let playable = tracks.filter(\.playableInJam)
      if !playable.isEmpty, playable.count <= 1_000 {
        Button { client.playlistPicker = JamPlaylistPicker(tracks: playable, album: album) } label: {
          Label("Add to Playlist", systemImage: "text.badge.plus")
        }
      }
      let state = heartStore.button(item, editable: true, library: client.hostLibrary)
      let liked = state.selected
      Button {
        guard client.canEditLibrary, liked == heartStore.liked(item) else { return }
        client.toggle(item)
      } label: {
        Label(
          state.failed
            ? (liked ? "Couldn’t remove from library. Try again" : "Couldn’t save to library. Try again")
            : (liked ? "Remove from Library" : "Save to Library"),
          systemImage: state.failed ? "exclamationmark.circle" : liked ? "heart.slash" : "heart"
        )
        Text(client.hostLibrary)
      }
      .accessibilityLabel(state.label)
    }
  }
}

extension View {
  func catalogRow() -> some View {
    listRowInsets(EdgeInsets())
      .listRowSeparator(.hidden)
      .listRowBackground(Color.clear)
  }
}

struct CatalogTitle: View {
  let title: String
  let explicit: Bool
  let size: CGFloat
  private var ink = CatalogInk()

  var body: some View {
    Group {
      if explicit {
        let mark = Text(Image(systemName: "e.square.fill"))
          .font(.system(size: (size * 0.68).rounded(), weight: .bold))
          .foregroundColor(ink.muted).baselineOffset(size * 0.1)
        Text("\(title)\u{00A0}\(mark)").accessibilityLabel("\(title), Explicit")
      } else {
        Text(title)
      }
    }
    .font(.system(size: size, weight: .bold))
  }
}

private struct ArtistLinks: View {
  let artists: [ArtistRef]
  @Environment(\.openJamPage) private var open

  var body: some View {
    ForEach(artists) { artist in
      Button { open(.artist(artist.id)) } label: {
        Label(artists.count > 1 ? "Go to \(artist.name)" : "Go to Artist", systemImage: "music.mic")
      }
    }
  }
}

enum CatalogCollection {
  case album(AlbumSummary)
  case artist(ArtistSummary)

  var item: JamSave {
    switch self {
    case .artist(let artist): .artist(artist)
    case .album(let album): .album(album)
    }
  }

  var title: String {
    switch self {
    case .artist(let artist): artist.name
    case .album(let album): album.title
    }
  }

  func hasMenu(_ selection: JamSelection, canEdit: Bool, canSuggest: Bool = false) -> Bool {
    if selection.tracks.contains(where: \.playableInJam) { return true }
    if canEdit || canSuggest { return true }
    if case .album(let album) = self { return !album.artists.isEmpty }
    return false
  }

  var artwork: Artwork? {
    switch self {
    case .artist(let artist): artist.image
    case .album(let album): album.artwork
    }
  }

  @MainActor func selection(client: JamClient) async throws -> JamSelection {
    switch self {
    case .album(let summary):
      var album = try await client.album(summary.id, wait: false)
      if album.detailPending == true && album.tracks.isEmpty { album = try await client.album(summary.id, wait: true) }
      return JamSelection(tracks: album.tracks, context: .album(album.summary))
    case .artist(let summary):
      var artist = try await client.api.artist(summary.id, wait: false)
      if artist.detailPending == true && artist.topTracks.isEmpty { artist = try await client.api.artist(summary.id, wait: true) }
      return JamSelection(tracks: artist.topTracks, context: .artist(artist.summary))
    }
  }
}

struct CollectionActions: View {
  let collection: CatalogCollection
  let selection: JamSelection
  var remaining: JamSongPages?
  var canSeedSimilar: Bool?
  @EnvironmentObject private var client: JamClient
  @Environment(\.openJamPage) private var open

  private var showsSimilar: Bool {
    client.canSuggest && (canSeedSimilar ?? selection.tracks.contains(where: \.canSeedSimilar))
  }

  private var artistLinks: [ArtistRef] {
    if case .album(let album) = collection { return album.artists }
    return []
  }

  var body: some View {
    JamPlayActions(selection: selection, remaining: remaining)
    if client.canEditLibrary {
      Section {
        switch collection {
        case .album(let album):
          JamSaveActions(item: collection.item, tracks: selection.tracks, album: album)
        case .artist:
          JamSaveActions(item: collection.item)
        }
      }
    }
    if showsSimilar || !artistLinks.isEmpty {
      Section {
        if showsSimilar {
          Button {
            switch collection {
            case .album(let album): open(.similar(.album(album.id)))
            case .artist(let artist): open(.similar(.artist(artist.id)))
            }
          } label: { Label("Similar Songs", systemImage: "waveform") }
        }
        if !artistLinks.isEmpty { ArtistLinks(artists: artistLinks) }
      }
    }
  }
}

extension JamClient {
  func enqueueWithFeedback(_ tracks: [QueueSeed], placement: EnqueuePlacement, songs: [TrackSummary]) {
    let accepted = canEnqueue(tracks.count)
    send(.enqueue(tracks: tracks, placement: placement), songs: songs)
    if accepted { UINotificationFeedbackGenerator().notificationOccurred(.success) }
  }
}

/// Tiles and the detail page use the same four commands. Only queue additions
/// wait for every playable song, even on a very long list.
enum JamCollectionPlay: String {
  case play, shuffle, next, last

  var enqueue: Bool { self == .next || self == .last }
  private var placement: EnqueuePlacement { self == .next ? .next : .last }

  func request(_ id: String) -> JamListPlayback.Request {
    enqueue ? .enqueue(id, placement) : .collection(id, shuffle: self == .shuffle)
  }

  @MainActor func perform(_ selection: JamSelection, client: JamClient) {
    if enqueue {
      let seeds = selection.seeds
      guard !seeds.isEmpty else { return client.notice = "No playable songs." }
      client.enqueueWithFeedback(seeds, placement: placement, songs: selection.tracks)
    } else if let command = selection.play(shuffle: self == .shuffle) {
      client.send(command, songs: selection.tracks)
    } else {
      client.notice = "No playable songs."
    }
  }
}

struct JamPlayActions: View {
  let selection: JamSelection
  var remaining: JamSongPages?
  @EnvironmentObject private var client: JamClient

  var body: some View {
    if remaining != nil || selection.tracks.contains(where: \.playableInJam) {
      Section {
        Button { send(.play) } label: { Label("Play", systemImage: "play.fill") }
        Button { send(.shuffle) } label: { Label("Shuffle", systemImage: "shuffle") }
        Button { send(.next) } label: {
          Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
        }
        Button { send(.last) } label: {
          Label("Add to Queue", systemImage: "text.line.last.and.arrowtriangle.forward")
        }
      }
    }
  }

  private func send(_ action: JamCollectionPlay) {
    if !action.enqueue { UISelectionFeedbackGenerator().selectionChanged() }
    guard let remaining else { return action.perform(selection, client: client) }
    let id = "\(selection.context.type.rawValue):\(selection.context.id ?? selection.context.title ?? "")"
    client.loadSelection(action.request(id), fallback: selection, load: {
      try await remaining.load(selection, enqueue: action.enqueue, api: $0)
    }) { songs in
      action.perform(songs, client: client)
    }
  }
}
