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
      let liked = heartStore.liked(item)
      Button { client.toggle(item) } label: {
        Label(liked ? "Remove from Library" : "Save to Library", systemImage: liked ? "heart.slash" : "heart")
        Text(client.hostLibrary)
      }
      if !tracks.isEmpty, tracks.count <= 1_000 {
        Button { client.playlistPicker = JamPlaylistPicker(tracks: tracks) } label: {
          Label("Add to Playlist", systemImage: "text.badge.plus")
        }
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

  func catalogList() -> some View {
    listStyle(.plain)
      .environment(\.defaultMinListRowHeight, 0)
      .scrollContentBackground(.hidden)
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

private struct CatalogRow<Content: View, Actions: View>: View {
  let name: String
  var numbered = false
  var trailing: CGFloat = 8
  var hasMenu = true
  var disabled = false
  var song: TrackSummary?
  var continuation: (() -> Void)?
  let select: () -> Void
  @ViewBuilder let content: () -> Content
  @ViewBuilder let actions: () -> Actions
  @Environment(\.displayScale) private var scale
  @Environment(\.dynamicTypeSize) private var size
  private var ink = CatalogInk()

  var body: some View {
    let gap: CGFloat = size.isAccessibilitySize ? 16 : 12
    let inset: CGFloat = numbered ? 18 : 22
    let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 0))
                                         : AnyLayout(HStackLayout(spacing: 0))
    layout {
      Button(action: select) {
        HStack(spacing: gap) { content() }
          .padding(.vertical, 7)
          .padding(.leading, inset)
          .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
          .contentShape(Rectangle())
      }
      .disabled(disabled)
      HStack(spacing: -3) {
        if let continuation {
          Button(action: continuation) {
            Image(systemName: "arrow.turn.down.right").foregroundStyle(ink.muted)
              .frame(width: 44, height: 44)
          }
          .accessibilityLabel("Continue from Here")
        }
        if let song { JamHeart(item: .track(song)).foregroundStyle(ink.muted) }
        if hasMenu {
          Menu(content: actions) {
            Image(systemName: "ellipsis")
              .foregroundStyle(ink.text)
              .frame(width: 44, height: 44)
              .contentShape(Rectangle())
          }
          .accessibilityLabel("Options for \(name)")
        }
      }
    }
    .padding(.trailing, trailing)
    .overlay(alignment: .bottom) {
      Rectangle().fill(ink.stroke).frame(height: 2 / scale)
        .padding(.leading, inset + (numbered ? 26 : 42) + gap)
        .padding(.trailing, trailing)
    }
    .buttonStyle(.plain)
    .contextMenu(menuItems: actions)
    .menuOrder(.fixed)
    .catalogRow()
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

struct SongRow: View {
  let selection: JamSelection
  let index: Int
  var note: String?
  var number: Int?
  var albumCredit: String?
  var mixed = false
  var onSelect: () -> Void = {}
  var remove: (() -> Void)?
  @EnvironmentObject private var client: JamClient
  @Environment(\.isEnabled) private var enabled
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size
  private var ink = CatalogInk()

  private var song: TrackSummary { selection.tracks[index] }
  private var current: Bool { song.id == client.live?.state.current?.trackId }
  private var other: Bool { PlaybackContext.isOther(selection.context, than: client.live?.state.context) }
  private var artists: [ArtistRef] {
    song.artists.filter { selection.context.type != .artist || $0.id != selection.context.id }
  }
  private var canOpenAlbum: Bool { number == nil && song.album != nil }
  private var canContinue: Bool {
    current && other && song.playableInJam && selection.tracks.count > 1 && selection.context.type != .other
  }

  var body: some View {
    let available = song.playableInJam
    CatalogRow(name: song.title, numbered: number != nil, trailing: selection.context.type == .search ? 22 : 8,
               hasMenu: client.canEditLibrary || available || canOpenAlbum || !artists.isEmpty,
               disabled: !available && !canOpenAlbum, song: song,
               continuation: canContinue ? { play(continuing: true) } : nil, select: select) {
      leading.accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        CatalogTitle(title: song.title, explicit: song.explicit == true)
          .font(.body)
          .lineLimit(size.isAccessibilitySize ? 4 : 2)
          .foregroundStyle(available ? ink.text : ink.muted)
        if song.artistCredit != albumCredit {
          Text(mixed ? "Song · \(song.artistCredit)" : song.artistCredit)
            .font(.subheadline)
            .foregroundStyle(ink.muted)
            .lineLimit(size.isAccessibilitySize ? 3 : (size >= .xxxLarge ? 2 : 1))
        }
        if let note, !note.isEmpty {
          Text(note).font(.footnote).foregroundStyle(ink.muted).lineLimit(2)
        }
      }
      .accessibilityValue(accessibilityValue)
    } actions: {
      if available {
        Section {
          if !current {
            Button { play() } label: { Label("Play Now", systemImage: "play.fill") }
          } else if client.live?.state.playing == false {
            Button { client.send(.play()) } label: { Label("Play", systemImage: "play.fill") }
          }
          if canContinue {
            Button { play(continuing: true) } label: { Label("Continue from Here", systemImage: "arrow.turn.down.right") }
          }
          if !current { next }
          enqueue
        }
      }
      Section { JamSaveActions(item: .track(song), tracks: [song]) }
      Section {
        if canOpenAlbum {
          Button { openAlbum() } label: { Label("Go to Album", systemImage: "square.stack") }
        }
        ArtistLinks(artists: artists)
      }
      if let remove, client.canEditLibrary {
        Button(role: .destructive, action: remove) { Label("Remove from Playlist", systemImage: "minus.circle") }
      }
    }
    .swipeActions(edge: .leading, allowsFullSwipe: true) {
      if enabled && available { enqueue.tint(.jamSwipeQueue) }
    }
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if enabled, let remove, client.canEditLibrary {
        Button(role: .destructive, action: remove) { Label("Remove from Playlist", systemImage: "minus.circle") }
      }
      if enabled && available && !current { next.tint(.jamSwipeNext) }
    }
  }

  private var accessibilityValue: String {
    [current ? (client.live?.state.playing == true ? "Playing" : "Paused") : nil,
     song.playableInJam ? nil : "Unavailable",
     song.durationMs > 0 ? formatDuration(song.durationMs) : nil].compactMap { $0 }.joined(separator: ", ")
  }

  @ViewBuilder private var leading: some View {
    if let number {
      Group {
        if current { indicator } else { Text(String(number)).font(.body.monospacedDigit()).minimumScaleFactor(0.55).lineLimit(1) }
      }
      .frame(width: 26)
      .foregroundStyle(current ? ink.text : ink.muted)
    } else {
      JamCover(artwork: song.album?.artwork, radius: 5)
        .frame(width: 42, height: 42)
        .opacity(song.playableInJam ? 1 : 0.5)
        .overlay {
          if current {
            RoundedRectangle(cornerRadius: 5).fill(.black.opacity(0.5))
            indicator.foregroundStyle(.white)
          }
        }
    }
  }

  @ViewBuilder private var indicator: some View {
    if client.live?.state.current?.state == .preparing {
      ProgressView().controlSize(.small)
    } else {
      JamPlayingBars(playing: client.live?.state.playing == true && client.live?.state.stalled == false)
    }
  }

  private var next: some View {
    Button { add(.next) } label: { Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward") }
  }

  private var enqueue: some View {
    Button { add(.last) } label: { Label("Add to Queue", systemImage: "text.line.last.and.arrowtriangle.forward") }
  }

  private func select() {
    if !song.playableInJam { openAlbum() }
    else if current && !other {
      onSelect()
      client.send(client.live?.state.playing == true ? .pause : .play())
    } else { play() }
  }

  private func openAlbum() {
    guard let album = song.album else { return }
    onSelect()
    open(.album(album.id))
  }

  private func play(continuing: Bool = false) {
    guard let command = selection.play(index, continuing: continuing) else { return }
    onSelect()
    client.send(command)
  }

  private func add(_ placement: EnqueuePlacement) {
    onSelect()
    client.send(.enqueue(tracks: [.init(track: song)], placement: placement))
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

  var page: JamPage {
    switch self {
    case .artist(let artist): .artist(artist.id)
    case .album(let album): .album(album.id)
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

/// The detail toolbar already has the full selection. Resolve it on demand for
/// compact search rows and tiles so scrolling never fans out detail requests.
struct CollectionActions: View {
  let collection: CatalogCollection
  var selection: JamSelection?
  var onSelect: () -> Void = {}

  var body: some View {
    JamPlayActions(selection: selection, onSelect: onSelect) { try await collection.selection(api: $0) }
    Section { JamSaveActions(item: collection.item, tracks: collection.isArtist ? [] : selection?.tracks ?? []) }
    if case .album(let album) = collection {
      Section { ArtistLinks(artists: album.artists) }
    }
  }
}

struct JamPlayActions: View {
  var selection: JamSelection?
  var onSelect: () -> Void = {}
  var resolve: ((JamAPI) async throws -> JamSelection)?
  @EnvironmentObject private var client: JamClient

  var body: some View {
    Section {
      Button { send { $0.play() } } label: { Label("Play", systemImage: "play.fill") }
      Button { send { .enqueue(tracks: $0.seeds, placement: .next) } } label: {
        Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
      }
      Button { send { .enqueue(tracks: $0.seeds, placement: .last) } } label: {
        Label("Add to Queue", systemImage: "text.line.last.and.arrowtriangle.forward")
      }
      Button { send { $0.play(shuffle: true) } } label: { Label("Shuffle", systemImage: "shuffle") }
    }
    .disabled(selection?.seeds.isEmpty == true)
  }

  private func send(_ command: @escaping (JamSelection) -> SessionCommand?) {
    onSelect()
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
        client.send(action)
      } catch {
        client.notice = "Can’t load the songs. Try again."
      }
    }
  }
}

struct CollectionRow: View {
  let collection: CatalogCollection
  var onSelect: () -> Void
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size
  private var ink = CatalogInk()

  private var caption: String {
    switch collection {
    case .artist: "Artist"
    case .album(let album): "\(albumTypeLabel(album.type)) · \(album.artistCredit)"
    }
  }

  var body: some View {
    CatalogRow(name: collection.title, trailing: 22) {
      onSelect()
      open(collection.page)
    } content: {
      JamCover(artwork: collection.artwork, radius: 8, artist: collection.isArtist)
        .frame(width: 42, height: 42)
      VStack(alignment: .leading, spacing: 3) {
        Text(collection.title).font(.subheadline.weight(.semibold)).foregroundStyle(ink.text)
        Text(caption).font(.footnote).foregroundStyle(ink.muted)
      }
      .lineLimit(size >= .xxxLarge ? 2 : 1)
    } actions: {
      CollectionActions(collection: collection, onSelect: onSelect)
    }
  }
}

struct CollectionTile: View {
  let collection: CatalogCollection
  let side: CGFloat
  var showArtist = false
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size
  private var ink = CatalogInk()

  var body: some View {
    Button { open(collection.page) } label: {
      VStack(alignment: .leading, spacing: 2) {
        JamCover(artwork: collection.artwork, size: side > 150 ? 600 : 300, radius: 9, artist: collection.isArtist)
          .frame(width: side, height: side).padding(.bottom, 4)
        Text(collection.title).font(.subheadline.weight(.semibold)).foregroundStyle(ink.text)
        if case .album(let album) = collection {
          let byline = [album.year.map(String.init), album.artistCredit].compactMap { $0 }.joined(separator: " · ")
          Text(showArtist ? byline : releaseSubtitle(year: album.year, type: album.type))
            .font(.footnote).foregroundStyle(ink.muted)
        }
      }
      .frame(width: side, alignment: .leading)
      .lineLimit(size >= .xxxLarge ? 2 : 1)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .contextMenu { CollectionActions(collection: collection) }
    .menuOrder(.fixed)
  }
}
