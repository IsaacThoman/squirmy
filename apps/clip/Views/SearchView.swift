import SwiftUI

enum JamPage: Hashable {
  case liked
  case playlist(String)
  case mix(String)
  case album(String)
  case artist(String)
  case releases(String, ArtistSectionKey, String)
}

private struct OpenJamPage: EnvironmentKey {
  static let defaultValue: (JamPage) -> Void = { _ in }
}

extension EnvironmentValues {
  var openJamPage: (JamPage) -> Void {
    get { self[OpenJamPage.self] }
    set { self[OpenJamPage.self] = newValue }
  }
}

private extension JamScope {
  var icon: String {
    switch self {
    case .all: "magnifyingglass"
    case .track: "music.note"
    case .album: "square.stack"
    case .artist: "music.mic"
    case .lyrics: "quote.bubble"
    case .credits: "person.2"
    }
  }

  var placeholder: String {
    switch self {
    case .all: "Songs, albums, artists"
    case .track: "Song titles"
    case .album: "Album titles"
    case .artist: "Artist names"
    case .lyrics: "Words from the lyrics"
    case .credits: "Songwriters, producers, players"
    }
  }
}

struct JamSearch: View {
  @State private var input = ""
  @State private var scope = JamScope.all
  @State private var filter = JamFilter()
  @State private var filtering = false
  @State private var previous: [JamResult] = []
  // Keep a guest's recents in this session only. Never read or write the host's history.
  @State private var recents: [JamResult] = []
  @Environment(\.dynamicTypeSize) private var size

  @FocusState private var focused: Bool

  var body: some View {
    VStack(spacing: 0) {
      VStack(spacing: 8) {
        HStack(spacing: 12) {
          scopeMenu
          Spacer(minLength: 0)
          if filter.collectionOnly { filters }
        }
        .frame(minHeight: 44)
        HStack(spacing: 7) {
          HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.jamMuted)
            TextField(scope.placeholder, text: $input)
              .focused($focused)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
              .submitLabel(.search)
              .onSubmit { focused = false }
              .accessibilityLabel("Search \(scope.label)")
            if !input.isEmpty {
              Button { input = ""; focused = true } label: {
                Image(systemName: "xmark.circle.fill").foregroundStyle(Color.jamMuted)
                  .frame(width: 44, height: 44)
              }.accessibilityLabel("Clear search")
            }
          }
          .padding(.leading, 16).padding(.trailing, input.isEmpty ? 14 : 2)
          .frame(minHeight: 46)
          .jamGlass()
          .contentShape(Capsule())
          .onTapGesture { focused = true }
          if focused {
            Button { input = ""; focused = false } label: {
              Image(systemName: "xmark").font(.body.weight(.medium)).frame(width: 46, height: 46)
            }
            .jamGlass()
            .accessibilityLabel("Cancel search")
          }
        }
      }
      .padding(.horizontal, 22).padding(.top, 14).padding(.bottom, 12)
      .foregroundStyle(Color.jamText).buttonStyle(.plain)
      results.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .sheet(isPresented: $filtering) {
      JamFilterEditor(draft: filter) { filter = $0 }
        .presentationDetents([.medium, .large])
    }
  }

  @ViewBuilder private var results: some View {
    let query = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if query.isEmpty {
      if recents.isEmpty {
        ScrollView {
          RemoteEmpty(title: "Search Music", symbol: "magnifyingglass",
                      message: "Find songs, albums and artists by name.")
            .padding(.top, 25)
        }
        .scrollDismissesKeyboard(.immediately)
      } else {
        List {
          let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                                                : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
          layout {
            Text("Recently Viewed").font(.title2.bold()).foregroundStyle(Color.jamText).accessibilityAddTraits(.isHeader)
            if !size.isAccessibilitySize { Spacer() }
            Button("Clear") { recents.removeAll() }
              .font(.subheadline).buttonStyle(.plain).foregroundStyle(Color.jamMuted).frame(minHeight: 44)
              .accessibilityLabel("Clear all recently viewed")
          }
          .padding(.horizontal, 22).padding(.top, 8).catalogRow()
          SearchRows(items: recents, query: "", mixed: true, onSelect: remember)
        }
        .catalogList()
        .modifier(RefreshSearchHearts(items: $recents))
        .scrollDismissesKeyboard(.immediately)
      }
    } else if query.utf16.count > 200 {
      RemoteEmpty(title: "Search Too Long", symbol: "text.magnifyingglass", message: "Try a shorter search.")
    } else {
      let search = JamQuery(text: query, scope: scope, filter: filter)
      ResultsList(query: search, previous: $previous, onSelect: remember) {
        scope = .all
        filter = JamFilter()
      }
      .id(search)
    }
  }

  private var scopeMenu: some View {
    Menu {
      Section { scopes([.all, .track, .artist, .album]) }
      Section("Words in Songs") { scopes([.lyrics, .credits]) }
      Section { filters }
    } label: {
      HStack(spacing: 7) {
        Text(scope == .all ? "Search" : scope.label)
          .font(.largeTitle.bold()).lineLimit(1).minimumScaleFactor(0.65)
        Image(systemName: "chevron.down").font(.body.weight(.semibold)).imageScale(.small).foregroundStyle(Color.jamMuted)
      }
      .foregroundStyle(Color.jamText)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .menuOrder(.fixed)
    .buttonStyle(.plain)
    .menuIndicator(.hidden)
    .accessibilityAddTraits(.isHeader)
    .accessibilityLabel("Search \(scope.label)")
    .accessibilityHint("Chooses what Search finds")
  }

  private func scopes(_ scopes: [JamScope]) -> some View {
    ForEach(scopes) { kind in
      Toggle(isOn: Binding(get: { kind == scope }, set: { _ in
        UISelectionFeedbackGenerator().selectionChanged()
        scope = kind
      })) {
        Label(kind.label, systemImage: kind.icon)
      }
    }
  }

  private var filters: some View {
    Button { filtering = true } label: {
      Label("Filters", systemImage: filter.collectionOnly ? "line.3.horizontal.decrease.circle.fill" : "slider.horizontal.3")
    }
    .accessibilityValue(filter.collectionOnly ? "Collection only" : "All music")
  }

  private func remember(_ item: JamResult) {
    focused = false
    recents.removeAll { $0.id == item.id }
    recents.insert(item, at: 0)
    recents = Array(recents.prefix(20))
  }
}

extension View {
  @ViewBuilder func jamGlass() -> some View {
    if #available(iOS 26, *) {
      glassEffect(.regular, in: .capsule)
    } else {
      background(.regularMaterial, in: Capsule())
    }
  }
}

private struct SearchRows: View {
  let items: [JamResult]
  let query: String
  let mixed: Bool
  let onSelect: (JamResult) -> Void

  var body: some View {
    ForEach(items) { item in
      switch item {
      case .artist(let artist):
        CollectionRow(collection: .artist(artist)) { onSelect(item) }
      case .album(let album):
        CollectionRow(collection: .album(album)) { onSelect(item) }
      case .track(let track, let detail):
        SongRow(selection: JamSelection(tracks: [track], context: .search(query)), index: 0,
                note: detail, mixed: mixed, onSelect: { onSelect(item) })
      }
    }
  }
}

/// Keep the ordering, current scroll position, snippets and the participant's
/// own Recent list while the host or another guest changes hearts.
private struct RefreshSearchHearts: ViewModifier {
  @Binding var items: [JamResult]
  var originalRevision: Int?
  @EnvironmentObject private var client: JamClient

  private struct Request: Equatable {
    let revision: Int
    let ids: [String]
  }

  func body(content: Content) -> some View {
    let request = Request(revision: client.libraryRevision, ids: items.map(\.id))
    content.task(id: request) {
      guard client.live?.libraryVersion != nil, originalRevision != request.revision, !items.isEmpty else { return }
      do {
        try await Task.sleep(for: .milliseconds(120))
        let updated = try await client.api.refreshedLikes(items)
        try Task.checkCancellation()
        guard request.revision == client.libraryRevision, request.ids == items.map(\.id) else { return }
        items = updated
      } catch {
        if !Task.isCancelled { client.notice = "Couldn’t refresh Library hearts. Try again." }
      }
    }
  }
}

private struct JamFilterEditor: View {
  @State var draft: JamFilter
  let save: (JamFilter) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("Genre", text: $draft.genre)
          Picker("Decade", selection: $draft.decade) {
            Text("Any").tag(nil as Int?)
            ForEach(Array(stride(from: Calendar.current.component(.year, from: Date()) / 10 * 10, through: 1900, by: -10)), id: \.self) { year in
              Text("\(String(year))s").tag(year as Int?)
            }
          }
          Picker("Quality", selection: $draft.quality) {
            Text("Any").tag(nil as String?)
            Text("Lossless").tag("lossless" as String?)
            Text("Hi-Res").tag("hi-res" as String?)
          }
          Toggle("Include Catalog", isOn: Binding(get: { !draft.collectionOnly }, set: { draft.catalog = $0 }))
            .disabled(draft.genreValue != nil || draft.decade != nil || draft.quality != nil)
        } footer: {
          Text("Genre, decade, and quality filters search the server’s collection only.")
        }
        Button("Reset") { draft = JamFilter() }
      }
      .navigationTitle("Filters")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Apply") {
            save(draft)
            dismiss()
          }
        }
      }
    }
  }
}

private struct ResultsList: View {
  let query: JamQuery
  @Binding var previous: [JamResult]
  let onSelect: (JamResult) -> Void
  let reset: () -> Void
  @EnvironmentObject private var client: JamClient
  @State private var items: [JamResult] = []
  @State private var page = 0
  @State private var retry = 0
  @State private var more = false
  @State private var loading = true
  @State private var failed = false
  @State private var catalogFailed = false
  @State private var completed: Request?
  @State private var showProgress = false
  @State private var firstRevision: Int?

  private struct Request: Equatable {
    let page: Int
    let retry: Int
  }

  var body: some View {
    let request = Request(page: page, retry: retry)
    let stale = loading && items.isEmpty && !previous.isEmpty
    List {
      SearchRows(items: stale ? previous : items, query: query.text, mixed: query.scope == .all, onSelect: onSelect)
        .disabled(stale)
        .allowsHitTesting(!stale)
        .accessibilityHidden(stale)
        .opacity(stale && showProgress ? 0.45 : 1)
      if !items.isEmpty {
        Group {
          if loading {
            ProgressView()
          } else if failed || catalogFailed {
            Button(catalogFailed ? "Catalog Unavailable · Retry" : "Search Failed · Retry") { retry += 1 }
          } else if more {
            Button("Show More") { page += 1 }
          }
        }
        .frame(maxWidth: .infinity).padding().catalogRow()
      }
    }
    .catalogList()
    .modifier(RefreshSearchHearts(items: $items, originalRevision: firstRevision))
    .scrollDismissesKeyboard(.immediately)
    .overlay {
      if items.isEmpty {
        if loading {
          if showProgress { ProgressView().accessibilityLabel("Searching") }
        } else if failed || catalogFailed {
          RemoteEmpty(title: "Can’t Search", symbol: "wifi.slash", message: "Try searching again in a moment.") {
            Button("Retry") { retry += 1 }
          }
        } else {
          RemoteEmpty(title: "No Results", symbol: "magnifyingglass", message: "Try another search or change the filters.") {
            if query.scope != .all || query.filter.collectionOnly { Button("Search Everything", action: reset) }
          }
        }
      }
    }
    .task(id: request) { await load(request) }
    .task(id: loading) {
      showProgress = false
      guard loading else { return }
      do {
        try await Task.sleep(for: .milliseconds(300))
        showProgress = true
      } catch {}
    }
  }

  private func load(_ request: Request) async {
    guard completed != request else { return }
    completed = nil
    failed = false
    loading = true
    catalogFailed = false
    let prior = request.page == 0 ? [] : items
    let seen = Set(prior.map(\.id))
    let offset = request.page * JamResults.pageSize
    do {
      if offset == 0 {
        try await Task.sleep(for: .milliseconds(190))
        firstRevision = client.libraryRevision
      }
      var pending = true
      var attempts = 0
      while pending {
        let results = try await client.api.search(query.text, scope: query.scope, filter: query.filter, offset: offset)
        try Task.checkCancellation()
        items = prior + results.items.filter { !seen.contains($0.id) }
        if offset == 0 { previous = items }
        more = results.hasMore && offset + JamResults.pageSize <= 450
        attempts += 1
        pending = results.status == .pending && attempts < 15
        catalogFailed = results.status == .failed || (results.status == .pending && !pending)
        if pending { try await Task.sleep(for: .milliseconds(900)) }
      }
      completed = request
    } catch {
      guard !Task.isCancelled else { return }
      failed = true
    }
    loading = false
  }
}
