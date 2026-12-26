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

  var body: some View {
    let liked = heartStore.liked(item)
    let icon = Group {
      if liked {
        Image(systemName: "heart.fill")
          .foregroundStyle(scheme == .dark ? Color(RGB(203, 193, 255)) : Color.jamAccent)
      } else {
        Image(systemName: "heart")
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
      .accessibilityLabel(liked ? "Remove from \(client.hostLibrary)" : "Save to \(client.hostLibrary)")
      .accessibilityAddTraits(liked ? .isSelected : [])
    } else if client.live?.allowLibraryEdits != nil {
      icon.accessibilityLabel(liked ? "Saved in \(client.hostLibrary)" : "Not saved in \(client.hostLibrary)")
    }
  }
}

struct JamSaveActions: View {
  let item: JamSave
  var tracks: [TrackSummary] = []
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var heartStore: JamHeartStore

  var body: some View {
    if client.canEditLibrary {
      if !tracks.isEmpty, tracks.count <= 1_000 {
        Button { client.playlistPicker = JamPlaylistPicker(tracks: tracks) } label: {
          Label("Add to Playlist", systemImage: "text.badge.plus")
        }
      }
      let liked = heartStore.liked(item)
      Button { client.toggle(item) } label: {
        Label(liked ? "Remove from Library" : "Save to Library", systemImage: liked ? "heart.slash" : "heart")
        Text(client.hostLibrary)
      }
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

  var body: some View {
    if explicit {
      Text("\(title)\u{00A0}\(Image(systemName: "e.square.fill"))")
        .imageScale(.small)
        .accessibilityLabel("\(title), Explicit")
    } else {
      Text(title)
    }
  }
}

private struct ArtistLinks: View {
  let artists: [ArtistRef]
  @Environment(\.openJamPage) private var open

  var body: some View {
    if artists.count == 1, let artist = artists.first {
      Button { open(.artist(artist.id)) } label: { Label("Go to Artist", systemImage: "music.mic") }
    } else if !artists.isEmpty {
      Menu {
        ForEach(artists) { artist in
          Button(artist.name) { open(.artist(artist.id)) }
        }
      } label: { Label("Go to Artist", systemImage: "music.mic") }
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

  var isArtist: Bool {
    if case .artist = self { return true }
    return false
  }

  var artwork: Artwork? {
    switch self {
    case .artist(let artist): artist.image
    case .album(let album): album.artwork
    }
  }

  func selection(api: JamAPI) async throws -> JamSelection {
    switch self {
    case .album(let summary):
      var album = try await api.album(summary.id, wait: false)
      if album.detailPending == true { album = try await api.album(summary.id, wait: true) }
      return JamSelection(tracks: album.tracks, context: .album(album.summary))
    case .artist(let summary):
      var artist = try await api.artist(summary.id, wait: false)
      if artist.detailPending == true { artist = try await api.artist(summary.id, wait: true) }
      return JamSelection(tracks: artist.topTracks, context: .artist(artist.summary))
    }
  }
}

struct CollectionActions: View {
  let collection: CatalogCollection
  let selection: JamSelection

  var body: some View {
    JamPlayActions(selection: selection)
    Section { JamSaveActions(item: collection.item, tracks: collection.isArtist ? [] : selection.tracks) }
    if case .album(let album) = collection {
      Section { ArtistLinks(artists: album.artists) }
    }
  }
}

struct JamPlayActions: View {
  var selection: JamSelection?
  var resolve: ((JamAPI) async throws -> JamSelection)?
  @EnvironmentObject private var client: JamClient

  var body: some View {
    Section {
      Button { send { $0.play() } } label: { Label("Play", systemImage: "play.fill") }
      Button { send { $0.play(shuffle: true) } } label: { Label("Shuffle", systemImage: "shuffle") }
      Button { send { .enqueue(tracks: $0.seeds, placement: .next) } } label: {
        Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
      }
      Button { send { .enqueue(tracks: $0.seeds, placement: .last) } } label: {
        Label("Add to Queue", systemImage: "text.line.last.and.arrowtriangle.forward")
      }
    }
    .disabled(selection?.seeds.isEmpty == true)
  }

  private func send(_ command: @escaping (JamSelection) -> SessionCommand?) {
    Task {
      do {
        let songs: JamSelection
        if let selection { songs = selection }
        else if let resolve { songs = try await resolve(client.api) }
        else { return }
        guard !songs.seeds.isEmpty, let action = command(songs) else {
          client.notice = "No playable songs."
          return
        }
        client.send(action, songs: songs.tracks)
      } catch {
        client.notice = "Can’t load the songs. Try again."
      }
    }
  }
}
