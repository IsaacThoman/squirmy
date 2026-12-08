import SwiftUI

/// The screen for a `BrowseRoute` on the root stack.
struct BrowseDestination: View {
  let route: BrowseRoute

  var body: some View {
    switch route {
    case .homeSection(let id): HomeSectionView(id: id)
    case .searchResults(let query, let kind): SearchKindView(query: query, kind: kind)
    case .artistSongs(let id): ArtistSongsView(id: id)
    case .artistReleases(let id, let key): ArtistReleasesView(id: id, key: key)
    case .similarArtists(let id): SimilarArtistsView(id: id)
    case .similarSongs(let seed, let id): MixView(source: .similar(seed, id))
    case .downloadedSongs: DownloadedSongsView()
    }
  }
}
