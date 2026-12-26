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
  var loadMore: (() -> Void)? { !loading && !failed && more ? action : nil }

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

private extension JamLibraryView {
  var title: String {
    switch self {
    case .large: "Large Grid"
    case .medium: "Grid"
    case .small: "Small Grid"
    case .list: "List"
    }
  }

  var symbol: String {
    switch self {
    case .large: "square.grid.2x2"
    case .medium: "square.grid.3x3"
    case .small: "square.grid.4x3.fill"
    case .list: "list.bullet"
    }
  }
}

struct JamLibrary: View {
  let retap: Int
  @EnvironmentObject private var client: JamClient
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  @State private var category = JamLibraryCategory.items
  @State private var order = JamLibrarySort.played
  @State private var songOrder = JamLibrarySort.recent
  @State private var view = JamLibraryView.medium
  @State private var searching = false
  @State private var input = ""
  @State private var homeRequest = 0
  private var source = JamListSource()

  private var query: String { input.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var sort: JamLibrarySort {
    if category == .tracks { return songOrder }
    return category.sorts.contains(order) ? order : .recent
  }

  var body: some View {
    JamTabPage { width, titleWidth in
      titleRow(width: width, option: view.effective(width: width, accessibility: false), titleWidth: titleWidth)
    } content: { width, row in
      let option = view.effective(width: width, accessibility: type.isAccessibilitySize)
      Group {
        if client.live?.allowLibraryEdits == nil {
          VStack(alignment: .leading, spacing: 0) {
            header(width: width, option: option, row: row)
            RemoteEmpty(title: "Library Unavailable", symbol: "music.note.list",
                        message: "This server doesn’t support a shared Library yet.")
              .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
        } else if category == .tracks {
          JamPaged(load: { try await $0.songs(liked: false, sort: sort, cursor: $1) }) { songs, footer in
            let matches = songs.filter { query.isEmpty || $0.title.localizedStandardContains(query) || $0.artistCredit.localizedStandardContains(query) }
            content(width: width, option: option, row: row, footer: footer, empty: matches.isEmpty) { list in
              let selection = JamSelection(tracks: matches, context: .init(type: .other, title: "Songs"))
              list.addSongs(selection, source: source, insetTrailing: 22)
            }
          }
        } else {
          JamPaged(load: { try await $0.library(category, sort: sort, cursor: $1) }) { items, footer in
            let matches = items.filter { query.isEmpty || $0.jamTitle.localizedStandardContains(query) || $0.jamByline.localizedStandardContains(query) }
            content(width: width, option: option, row: row, footer: footer, empty: matches.isEmpty) { list in
              let grid = JamBrowseLayout.grid(width: width, view: option, wrap: type >= .xxxLarge)
              list.addCollections(matches, source: source, section: "library",
                                  layout: option == .list ? .rows(50) : .grid(grid), canPin: category == .items)
            }
          }
        }
      }
      .id([category.rawValue, sort.rawValue])
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color.jamText)
  }

  private func content(width: CGFloat, option: JamLibraryView, row: JamTabRow?, footer: JamPageFooter, empty: Bool,
                       build: (inout JamListContent) -> Void) -> some View {
    var list = JamListContent()
    list.addSection("header", slot: "header")
    build(&list)
    var slots = ["header": AnyView(header(width: width, option: option, row: row))]
    if empty && footer.complete {
      slots["footer"] = AnyView(RemoteEmpty(title: query.isEmpty ? "No \(category.title) Yet" : "No Results",
                                            symbol: query.isEmpty ? category.symbol : "magnifyingglass",
                                            message: query.isEmpty ? "" : "Check the spelling or try a new search."))
    } else if !footer.complete {
      slots["footer"] = AnyView(footer)
    }
    if slots["footer"] != nil { list.addSection("footer", slot: "footer") }
    // A filter with no matches on this page has no last visible row to
    // trigger pagination. Keep walking the server cursor until one appears.
    let findMore = empty && footer.loadMore != nil
    return JamNativeList(content: list, slots: slots, tabRow: row, homeRequest: homeRequest + retap, onEnd: footer.loadMore)
      .task(id: findMore) {
        if findMore {
          do { try await Task.sleep(for: .milliseconds(190)) } catch { return }
          footer.loadMore?()
        }
      }
  }

  private func titleRow(width: CGFloat, option: JamLibraryView, titleWidth: CGFloat?) -> some View {
    HStack(spacing: 12) {
      BrowseTitleMenu(title: category.title, hint: "Chooses what the Library shows",
                      size: titleWidth == nil ? 34 * min(scale, 1.3) : 34, singleLine: titleWidth != nil,
                      textColor: .jamText, chevronColor: .jamMuted) {
        Section {
          Picker(selection: $category, label: EmptyView()) {
            ForEach(JamLibraryCategory.allCases, id: \.self) { group in
              Label(group.title, systemImage: group.symbol).tag(group)
            }
          }.pickerStyle(.inline)
        }
        if client.live?.allowLibraryEdits != nil {
          Section {
            Button { open(.liked) } label: { Label("Liked Songs", systemImage: "heart") }
          }
        }
      }
      .menuOrder(.fixed)
      .tint(.jamText)
      .frame(width: titleWidth, alignment: .leading)
      if titleWidth != nil { Spacer(minLength: 0) }
      if client.live?.allowLibraryEdits != nil { controls(width: width, option: option, inline: titleWidth != nil) }
    }
  }

  private func header(width: CGFloat, option: JamLibraryView, row: JamTabRow?) -> some View {
    let grid = !searching && category != .tracks && option != .list
    let caption: CGFloat = grid ? 23 : 16
    // Keep the guest's permission caption in the gap above the tiles. On
    // iPad the first cover starts four points under the other tabs' content.
    let top = row.map { max($0.top + 44, $0.contentTop + (grid ? 4 : 0) - caption - (searching ? 6 : 0)) }
    return VStack(alignment: .leading, spacing: 0) {
      if row == nil { titleRow(width: width, option: option, titleWidth: nil).frame(minHeight: 48) }
      if let editing = client.live?.allowLibraryEdits {
        HStack(spacing: 5) {
          Text(client.hostLibrary).lineLimit(1)
          Text("·")
          Text(editing ? "Can Edit" : "View Only").layoutPriority(1)
        }
        .font(.caption)
        .foregroundStyle(Color.jamMuted)
        .frame(minHeight: caption, alignment: .topLeading)
        .accessibilityElement(children: .combine)
      }
      if searching {
        BrowseSearchField(placeholder: "Find in the library", text: $input, autoFocus: true,
                          textColor: .jamText, mutedColor: .jamMuted)
          .padding(.top, 6)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 22).padding(.top, top ?? 12)
    .padding(.bottom, searching ? 16 : 0)
    .foregroundStyle(Color.jamText)
  }

  private func controls(width: CGFloat, option: JamLibraryView, inline: Bool) -> some View {
    let showViews = category != .tracks && !type.isAccessibilitySize
    let showSort = !category.sorts.isEmpty
    return HStack(spacing: 0) {
      if client.canEditLibrary {
        BrowseButton(label: "New Playlist", icon: "plus", textColor: .jamText, accentColor: .jamAccent) {
          guard client.canEditLibrary else { return }
          UISelectionFeedbackGenerator().selectionChanged()
          client.playlistPicker = JamPlaylistPicker(tracks: [])
        }
      }
      BrowseButton(label: searching ? "Close Library Search" : "Search Library", icon: searching ? "xmark" : "magnifyingglass",
                   textColor: .jamText, accentColor: .jamAccent) {
        UISelectionFeedbackGenerator().selectionChanged()
        searching.toggle()
        if inline && searching { homeRequest += 1 }
        if !searching { input = "" }
      }
      if showViews || showSort {
        Menu {
          // Match NavChoices in the phone app. An inline Picker hides the
          // section headings that distinguish the two groups of checkmarks.
          if showSort {
            Section("Sort By") {
              ForEach(category.sorts, id: \.self) { value in
                Toggle(value.label, isOn: Binding(get: { sort == value }, set: { _ in
                  UISelectionFeedbackGenerator().selectionChanged()
                  if category == .tracks { songOrder = value } else { order = value }
                  homeRequest += 1
                }))
              }
            }
          }
          if showViews {
            Section("View As") {
              ForEach(JamLibraryView.choices(width: width), id: \.self) { value in
                Toggle(isOn: Binding(get: { option == value }, set: { _ in
                  UISelectionFeedbackGenerator().selectionChanged()
                  view = value
                  homeRequest += 1
                })) { Label(value.title, systemImage: value.symbol) }
              }
            }
          }
        } label: {
          BrowseSymbol(name: "ellipsis", size: 19, color: .jamText)
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .menuOrder(.fixed)
        .tint(.jamText)
        .accessibilityLabel(showSort && showViews ? "Sort and View" : showSort ? "Sort" : "View")
      }
    }
    .fixedSize()
    .jamGlass()
  }
}

extension LibraryItem {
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
    case .artist: pinned ? "Artist" : ""
    case .playlist, .liked: "Playlist"
    case .mix: "Mix"
    }
  }
}

struct JamLibraryArt: View {
  let item: LibraryItem
  let size: CGFloat
  @EnvironmentObject private var client: JamClient
  @Environment(\.jamArtworkPage) private var artwork
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.displayScale) private var scale

  var body: some View {
    Art(art: item.coverArt(api: client.artworkAPI, side: size, scale: scale), size: size, dim: item.jamDim,
        theme: .jam(dark: scheme == .dark, artwork: artwork, high: contrast == .increased))
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }

  private struct Art: UIViewRepresentable {
    let art: CoverArt
    let size: CGFloat
    let dim: Bool
    let theme: ListTheme

    func makeUIView(context: Context) -> CollectionCoverView { CollectionCoverView() }
    func updateUIView(_ view: CollectionCoverView, context: Context) {
      view.configure(art, size: size, colors: ListColors(theme), dim: dim)
    }
    static func dismantleUIView(_ view: CollectionCoverView, coordinator: Void) { view.clear() }
  }
}
