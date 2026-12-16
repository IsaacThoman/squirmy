import SwiftUI

private extension JamLibraryCategory {
  var title: String {
    switch self {
    case .items: "Library"
    case .playlists: "Playlists"
    case .mixes: "Mixes"
    case .albums: "Albums"
    case .artists: "Artists"
    case .tracks: "Songs"
    }
  }

  var symbol: String {
    switch self {
    case .items: "music.note.house"
    case .playlists: "music.note.list"
    case .mixes: "waveform"
    case .albums: "square.stack"
    case .artists: "music.mic"
    case .tracks: "music.note"
    }
  }
}

private extension JamLibrarySort {
  var label: String {
    switch self {
    case .played: "Recently Played"
    case .recent: "Recently Added"
    case .title: "Title"
    case .artist: "Artist"
    case .year: "Year"
    }
  }
}

/// Shared pagination for the grid, song lists and playlist picker. Keep the
/// previous page on screen if a refresh fails, with a retry at the bottom.
struct JamPaged<Item: Codable & Identifiable & Sendable, Content: View>: View {
  let load: (JamAPI, String?) async throws -> Page<Item>
  @ViewBuilder let content: ([Item], JamPageFooter) -> Content
  @EnvironmentObject private var client: JamClient
  @State private var pages = JamLibraryPages<Item>()
  @State private var requested = 1
  @State private var attempt = 0
  @State private var loading = true
  @State private var failed = false

  var body: some View {
    let revision = client.libraryRevision
    content(pages.rows, JamPageFooter(loading: loading, failed: failed, more: pages.cursor != nil) {
      if failed { attempt += 1 } else { requested += 1 }
    })
    .task(id: [revision, requested, attempt]) {
      if pages.revision == revision && pages.count == requested && !failed { return }
      loading = true
      failed = false
      do {
        let result = try await pages.loaded(revision: revision, pageCount: requested) { cursor in
          try await load(client.api, cursor)
        }
        try Task.checkCancellation()
        pages = result
      } catch {
        if Task.isCancelled { return }
        failed = true
      }
      loading = false
    }
  }
}

struct JamPageFooter: View {
  let loading: Bool
  let failed: Bool
  let more: Bool
  let action: () -> Void
  var complete: Bool { !loading && !failed && !more }

  var body: some View {
    if !complete {
      Group {
        if loading {
          ProgressView().accessibilityLabel("Loading Library")
        } else {
          Button(failed ? "Couldn’t Load Music · Try Again" : "Show More", action: action)
            .buttonStyle(.plain).foregroundStyle(Color.jamAccent)
        }
      }
      .frame(maxWidth: .infinity, minHeight: 56)
      .catalogRow()
    }
  }
}

struct JamLibrary: View {
  @EnvironmentObject private var client: JamClient
  @Environment(\.openJamPage) private var open
  @State private var category = JamLibraryCategory.items
  @State private var order = JamLibrarySort.played
  @State private var grid = true
  @State private var searching = false
  @State private var input = ""
  @FocusState private var focused: Bool

  private var query: String { input.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var sort: JamLibrarySort { category.sorts.contains(order) ? order : .recent }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 4) {
        Menu {
          Picker("Library", selection: $category) {
            ForEach(JamLibraryCategory.allCases, id: \.self) { group in
              Label(group.title, systemImage: group.symbol).tag(group)
            }
          }
          if client.live?.allowLibraryEdits != nil {
            Button { open(.liked) } label: { Label("Liked Songs", systemImage: "heart") }
          }
        } label: {
          HStack(spacing: 7) {
            Text(category.title).font(.largeTitle.bold()).lineLimit(1).minimumScaleFactor(0.62)
            Image(systemName: "chevron.down").font(.subheadline.weight(.semibold)).foregroundStyle(Color.jamMuted)
          }
        }
        .menuIndicator(.hidden)
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint("Chooses what the Library shows")
        Spacer(minLength: 0)
        if client.live?.allowLibraryEdits != nil { controls }
      }
      .frame(minHeight: 44)
      .padding(.top, 14).padding(.horizontal, 22)
      if let editing = client.live?.allowLibraryEdits {
        HStack(spacing: 5) {
          Text(client.hostLibrary).lineLimit(1)
          Text("·")
          Text(editing ? "Can Edit" : "View Only").layoutPriority(1)
        }
        .font(.footnote).foregroundStyle(Color.jamMuted)
        .padding(.horizontal, 22).padding(.bottom, 8)
        .accessibilityElement(children: .combine)
        if searching { field }
        Group {
          if category == .tracks {
            JamLibrarySongs(liked: false, sort: sort, query: query)
          } else {
            JamLibraryCollections(category: category, sort: sort, grid: grid, query: query)
          }
        }
        .id([category.rawValue, sort.rawValue])
        .scrollDismissesKeyboard(.immediately)
      } else {
        RemoteEmpty(title: "Library Unavailable", symbol: "music.note.list",
                    message: "This server doesn’t support a shared Library yet.")
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color.jamText)
  }

  private var controls: some View {
    HStack(spacing: 0) {
      if client.canEditLibrary {
        Button { client.playlistPicker = JamPlaylistPicker(tracks: []) } label: {
          Image(systemName: "plus").frame(width: 44, height: 44)
        }
        .accessibilityLabel("New Playlist")
      }
      Button {
        searching.toggle()
        if !searching { input = "" }
      } label: {
        Image(systemName: searching ? "xmark" : "magnifyingglass").frame(width: 44, height: 44)
      }
      .accessibilityLabel(searching ? "Close Search" : "Search Library")
      Menu {
        if !category.sorts.isEmpty {
          Picker("Sort By", selection: Binding(get: { sort }, set: { order = $0 })) {
            ForEach(category.sorts, id: \.self) { sort in Text(sort.label).tag(sort) }
          }
          .pickerStyle(.inline)
        }
        if category != .tracks {
          Picker("View As", selection: $grid) {
            Label("Grid", systemImage: "square.grid.2x2").tag(true)
            Label("List", systemImage: "list.bullet").tag(false)
          }
          .pickerStyle(.inline)
        }
      } label: {
        Image(systemName: "ellipsis").frame(width: 44, height: 44)
      }
      .accessibilityLabel("Library Options")
    }
    .padding(.horizontal, 6).jamGlass()
  }

  private var field: some View {
    HStack(spacing: 10) {
      Image(systemName: "magnifyingglass").foregroundStyle(Color.jamMuted)
      TextField("Filter \(category.title)", text: $input)
        .focused($focused).autocorrectionDisabled().textInputAutocapitalization(.never)
        .onAppear { focused = true }
      if !input.isEmpty {
        Button { input = "" } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(Color.jamMuted).frame(width: 44, height: 44)
        }
        .accessibilityLabel("Clear Search")
      }
    }
    .padding(.leading, 16).padding(.trailing, input.isEmpty ? 16 : 2)
    .frame(minHeight: 46)
    .jamGlass()
    .padding(.horizontal, 22).padding(.bottom, 10)
  }
}

private struct JamLibraryCollections: View {
  let category: JamLibraryCategory
  let sort: JamLibrarySort
  let grid: Bool
  let query: String
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.openJamPage) private var open
  @EnvironmentObject private var client: JamClient

  var body: some View {
    JamPaged(load: { try await $0.library(category, sort: sort, cursor: $1) }) { items, footer in
      let filtered = items.filter { query.isEmpty || $0.jamTitle.localizedStandardContains(query) || $0.jamByline.localizedStandardContains(query) }
      GeometryReader { area in
        let count = grid ? jamColumns(area.size.width, type) : 1
        let side = max(1, floor((area.size.width - 44 - 12 * CGFloat(count - 1)) / CGFloat(count)))
        ScrollView {
          LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: 12, alignment: .topLeading), count: count),
                    alignment: .leading, spacing: grid ? 18 : 0) {
            ForEach(filtered) { item in
              Button { open(item.jamPage) } label: {
                row(item, side: side)
              }
              .contextMenu { options(item) }
              .menuOrder(.fixed)
            }
          }
          .padding(.horizontal, 22)
          if filtered.isEmpty && footer.complete {
            RemoteEmpty(title: query.isEmpty ? "No \(category.title) Yet" : "No Results",
                        symbol: category.symbol, message: query.isEmpty ? "" : "Try a different search.")
          }
          footer
        }
        .frame(maxWidth: .infinity)
      }
    }
  }

  private func row(_ item: LibraryItem, side: CGFloat) -> some View {
    let layout = grid ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 12))
    return layout {
      JamLibraryArt(item: item, size: grid ? side : 48)
      VStack(alignment: .leading, spacing: 2) {
        Text(item.jamTitle).font(.subheadline.weight(.semibold))
        if item.pinned || !item.jamByline.isEmpty {
          HStack(spacing: 4) {
            if item.pinned { Image(systemName: "pin.fill").accessibilityLabel("Pinned") }
            if !item.jamByline.isEmpty { Text(item.jamByline) }
          }
          .font(.footnote).foregroundStyle(Color.jamMuted)
        }
      }
      .lineLimit(type >= .xxxLarge ? 2 : 1)
      if !grid { Spacer(minLength: 0) }
    }
    .padding(.vertical, grid ? 0 : 6)
    .frame(width: side, alignment: .leading).contentShape(Rectangle())
  }

  @ViewBuilder private func options(_ item: LibraryItem) -> some View {
    switch item {
    case .album(let album, _, _): CollectionActions(collection: .album(album))
    case .artist(let artist, _, _): CollectionActions(collection: .artist(artist))
    case .playlist(let playlist, _, _):
      JamPlayActions(resolve: { api in
        let detail = try await api.playlist(playlist.id)
        return JamSelection(tracks: detail.items?.map(\.track) ?? [], context: .playlist(playlist))
      })
    case .mix(let mix, _, _):
      JamPlayActions(resolve: { api in
        let detail = try await api.mix(mix.id)
        return JamSelection(tracks: detail.tracks, context: .mix(mix))
      })
      if !mix.custom { JamSaveActions(item: .mix(mix)) }
    case .liked:
      JamPlayActions(resolve: { try await $0.likedSelection() })
    }
    if client.canEditLibrary && category == .items {
      Button {
        Task { _ = await client.editLibrary { try await $0.pin(item, pinned: !item.pinned) } }
      } label: {
        Label(item.pinned ? "Unpin" : "Pin", systemImage: item.pinned ? "pin.slash" : "pin")
      }
    }
  }
}

extension LibraryItem {
  var jamPage: JamPage {
    switch self {
    case .album(let album, _, _): .album(album.id)
    case .artist(let artist, _, _): .artist(artist.id)
    case .playlist(let list, _, _): .playlist(list.id)
    case .mix(let mix, _, _): .mix(mix.id)
    case .liked: .liked
    }
  }

  var jamTitle: String {
    switch self {
    case .album(let album, _, _): album.title
    case .artist(let artist, _, _): artist.name
    case .playlist(let list, _, _): list.name
    case .mix(let mix, _, _): mix.coverName
    case .liked: "Liked Songs"
    }
  }

  var jamByline: String {
    switch self {
    case .album(let album, _, _): album.artistCredit
    case .artist: ""
    case .playlist, .liked: "Playlist"
    case .mix: "Mix"
    }
  }
}

struct JamLibraryArt: View {
  let item: LibraryItem
  let size: CGFloat

  var body: some View {
    Group {
      switch item {
      case .album(let album, _, _):
        JamCover(artwork: album.artwork, size: size > 150 ? 600 : 300, radius: 9)
          .opacity(album.availability == .none ? 0.5 : 1)
      case .artist(let artist, _, _):
        JamCover(artwork: artist.image, size: size > 150 ? 600 : 300, artist: true)
      case .liked:
        Color(CollectionCovers.likedTone)
          .overlay { Image(systemName: "heart.fill").font(.system(size: size * 0.24)).foregroundStyle(.white) }
      case .playlist(let list, _, _):
        if list.artworks.count >= 4 {
          VStack(spacing: 0) {
            ForEach(0..<2) { row in
              HStack(spacing: 0) {
                ForEach(0..<2) { column in
                  JamCover(artwork: list.artworks[row * 2 + column], radius: 0)
                    .frame(width: size / 2, height: size / 2)
                }
              }
            }
          }
        } else if let first = list.artworks.first {
          JamCover(artwork: first, size: size > 150 ? 600 : 300, radius: 0)
        } else { madeCover([]) }
      case .mix(let mix, _, _):
        madeCover(mix.artworks)
      }
    }
    .frame(width: size, height: size)
    .clipShape(RoundedRectangle(cornerRadius: size < 72 ? 6 : 9))
    .accessibilityHidden(true)
  }

  private func madeCover(_ covers: [Artwork]) -> some View {
    let layout = MadeCoverLayout(size: size)
    let tone = CollectionCovers.artTone(color: covers.first?.color, thumbhash: covers.first?.thumbhash)
    return Color(tone).overlay {
      if size >= MadeCoverLayout.nameMinimum {
        VStack(alignment: .leading, spacing: 0) {
          Text(item.jamTitle).font(.system(size: layout.font, weight: .bold)).lineLimit(layout.lines)
            .minimumScaleFactor(0.76).foregroundStyle(.white)
          Spacer(minLength: 0)
          HStack(spacing: layout.gap) {
            ForEach(covers.indices.prefix(CollectionCovers.madeCount), id: \.self) { index in
              JamCover(artwork: covers[index], radius: layout.tileRadius).frame(width: layout.tile, height: layout.tile)
            }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, layout.inset).padding(.top, layout.top).padding(.bottom, layout.inset)
      } else {
        Image(systemName: "music.note.list").foregroundStyle(.white)
      }
    }
  }
}
