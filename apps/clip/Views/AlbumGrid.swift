import SwiftUI

/// Releases and genres use the same grid size the guest chose in Library.
struct JamAlbumGrid: View {
  let title: String
  var artist: String?
  var excludingArtist: String?
  var expected: Int?
  var showArtist = false
  var recommended: [AlbumSummary] = []
  var loadingRecommendations = false
  let load: (JamAPI, String?) async throws -> Page<AlbumSummary>
  @AppStorage("jam.libraryView") private var view = JamLibraryView.medium
  @AppStorage("jam.libraryGridSize") private var previousGrid = JamLibraryView.medium
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  private var source = JamListSource()

  var body: some View {
    JamPaged(load: load) { albums, footer in
      GeometryReader { bounds in
        grid(albums, width: bounds.size.width, footer: footer)
      }
    }
    .jamPageChrome(grid: true) {}
  }

  private func grid(_ albums: [AlbumSummary], width: CGFloat, footer: JamPageFooter) -> some View {
    let layout = JamBrowseLayout.grid(width: width, view: view.gridSize(previous: previousGrid), wrap: source.type >= .xxxLarge,
                                      largest: source.type >= .accessibility3)
    let empty = albums.isEmpty && recommended.isEmpty
    var content = JamListContent()
    var slots = ["header": AnyView(header)]
    content.addSection("header", slot: "header")
    if !recommended.isEmpty {
      content.addTitle("Recommended", section: "recommendedTitle")
      content.addCollections(recommended.map { .album($0, playedAt: nil, pinned: false) },
                             source: source, section: "recommended", layout: .grid(layout))
      if !albums.isEmpty { content.addTitle("In \(source.client.hostLibrary)", section: "albumsTitle", top: 10) }
    }
    content.addCollections(albums.map { .album($0, playedAt: nil, pinned: false) },
                           source: source, section: "albums", layout: .grid(layout),
                           excludingArtist: excludingArtist, subtitle: { item in
      guard excludingArtist != nil, case .album(let album, _, _) = item else { return item.jamByline }
      if showArtist {
        return [album.year.map(String.init), album.artistCredit].compactMap { $0 }.joined(separator: " · ")
      }
      return releaseSubtitle(year: album.year, type: album.type)
    })
    content.addSection("footer", slot: "footer")
    if empty && (footer.loading || loadingRecommendations) {
      slots["footer"] = AnyView(JamSkeletonGrid(layout: layout, expected: expected))
    } else if empty && footer.failed {
      slots["footer"] = AnyView(JamLoadFailure(action: footer.action))
    } else if empty && footer.complete {
      slots["footer"] = AnyView(RemoteEmpty(title: "No Albums Yet", symbol: "square.stack",
                                          message: artist == nil ? "Albums tagged \(title) show up here." : ""))
    } else if footer.failed || footer.loading || (albums.isEmpty && footer.more) {
      slots["footer"] = AnyView(footer)
    } else {
      slots["footer"] = AnyView(Color.clear.frame(height: 0))
    }
    return JamNativeList(content: content, slots: slots, onEnd: footer.loadMore)
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let artist {
        Text(artist).font(.subheadline.weight(.semibold)).lineLimit(1)
          .foregroundStyle(Color.jamMuted).padding(.top, 10)
      }
      Text(title).font(.system(size: 34 * min(scale, 1.3), weight: .bold))
        .foregroundStyle(Color.jamText)
        .accessibilityAddTraits(.isHeader)
        .frame(minHeight: 48)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 22).padding(.bottom, 23)
  }
}

struct JamGenrePage: View {
  let name: String
  let expected: Int
  @EnvironmentObject private var client: JamClient
  @State private var picks: [AlbumSummary]?
  @State private var loadedRevision: Int?

  var body: some View {
    JamAlbumGrid(title: name, expected: expected, recommended: picks ?? [], loadingRecommendations: picks == nil) {
      try await $0.genreAlbums(name, cursor: $1)
    }
    .task(id: client.libraryRevision) {
      let revision = client.libraryRevision
      guard revision != loadedRevision else { return }
      // Never hold up the guest's albums on an optional recommendation.
      let result = try? await client.api.recommended(name)
      guard !Task.isCancelled else { return }
      picks = result ?? []
      if result != nil { loadedRevision = revision }
    }
  }
}
