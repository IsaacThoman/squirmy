import SwiftUI

enum JamPage: Hashable {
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
}

struct JamSearch: View {
  @State private var input = ""
  @State private var scope = JamScope.all
  @State private var filter = JamFilter()
  @State private var filtering = false

  var body: some View {
    let query = input.trimmingCharacters(in: .whitespacesAndNewlines)
    Group {
      if query.isEmpty {
        RemoteEmpty(title: "Search Music", symbol: "magnifyingglass",
                    message: "Play a song on the host’s device or add it to the queue.")
      } else if query.utf16.count > 200 {
        RemoteEmpty(title: "Search Too Long", symbol: "text.magnifyingglass",
                    message: "Try a shorter search.")
      } else {
        let search = JamQuery(text: query, scope: scope, filter: filter)
        ResultsList(query: search) {
          scope = .all
          filter = JamFilter()
        }
        .id(search)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    // Search hides the navigation toolbar while the keyboard is visible.
    // Keep the scope reachable without dismissing or clearing a query.
    .safeAreaInset(edge: .top, spacing: 0) {
      HStack {
        Menu {
          Picker("Search", selection: $scope) {
            ForEach(JamScope.allCases) { kind in Label(kind.label, systemImage: kind.icon).tag(kind) }
          }
        } label: {
          HStack(spacing: 4) {
            Text(scope.label)
            Image(systemName: "chevron.down").font(.caption.weight(.semibold))
          }
          .frame(minHeight: 44)
        }
        .menuOrder(.fixed)
        .accessibilityLabel("Search \(scope.label)")
        Spacer()
        Button { filtering = true } label: {
          Label("Filters", systemImage: filter.collectionOnly ? "line.3.horizontal.decrease.circle.fill" : "slider.horizontal.3")
            .frame(minHeight: 44)
        }
      }
      .font(.subheadline.weight(.semibold))
      .padding(.horizontal)
      .background(.bar)
    }
    .navigationTitle("Search")
    .searchable(text: $input, placement: .navigationBarDrawer(displayMode: .always), prompt: "Artists, songs, albums, and more")
    .autocorrectionDisabled()
    .sheet(isPresented: $filtering) {
      JamFilterEditor(draft: filter) { filter = $0 }
        .presentationDetents([.medium, .large])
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

  private struct Request: Equatable {
    let page: Int
    let retry: Int
  }

  var body: some View {
    let request = Request(page: page, retry: retry)
    List {
      ForEach(items) { item in
        switch item {
        case .artist(let artist): ArtistRow(artist: artist)
        case .album(let album): AlbumRow(album: album)
        case .track(let track, let detail):
          SongRow(selection: JamSelection(tracks: [track], context: .search(query.text)), index: 0, note: detail)
        }
      }
      if !items.isEmpty {
        if loading {
          ProgressView().frame(maxWidth: .infinity)
        } else if failed || catalogFailed {
          Button(catalogFailed ? "Catalog Unavailable · Retry" : "Search Failed · Retry") { retry += 1 }
        } else if more {
          Button("Show More") { page += 1 }
        }
      }
    }
    .listStyle(.plain)
    .scrollDismissesKeyboard(.immediately)
    .overlay {
      if items.isEmpty {
        if loading { ProgressView("Searching…") }
        else if failed || catalogFailed {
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
      if offset == 0 { try await Task.sleep(for: .milliseconds(190)) }
      var pending = true
      var attempts = 0
      while pending {
        let results = try await client.api.search(query.text, scope: query.scope, filter: query.filter, offset: offset)
        try Task.checkCancellation()
        items = prior + results.items.filter { !seen.contains($0.id) }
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
