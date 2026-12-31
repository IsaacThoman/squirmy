import SwiftUI

/**
 * Liked Songs: the songs the user hearted, newest first, as a playlist's page with Squirmy's
 * lavender heart for a cover. It pages in its songs, so thousands stay smooth; offline it
 * shows what was saved, and a download plays without a connection.
 */
struct LikedSongsView: View {
  @Environment(AppModel.self) private var app
  @State private var liked = PagedLoader<TrackSummary> { .likedTracks(cursor: $0) }

  var body: some View {
    let offlineSongs = app.isOffline ? app.downloads.index.downloadedLikedSongs : nil
    Group {
      if let offlineSongs {
        let hasPlayable = offlineSongs.contains(where: app.canPlay)
        DetailPager(palette: .brand) {
          HeroPage(
            title: "Liked Songs", subtitle: plural(offlineSongs.count, "song"), palette: .brand, canPlay: hasPlayable,
            download: (.liked, likedSongsId), play: { app.play(offlineSongs, context: .liked) }, menu: .liked()
          ) {
            LikedSongsTile(cornerRadius: 0)
          }
        } content: {
          SongsPage(
            tracks: offlineSongs, rowIDs: offlineSongs.enumerated().map { "\($0.offset)-\($0.element.id)" }, hasPlayable: hasPlayable,
            context: .liked, download: (.liked, likedSongsId, "Liked Songs"),
            footer: [plural(offlineSongs.count, "song")],
            empty: ("No liked songs downloaded", "Downloaded liked songs show here offline.")
          )
        }
      } else if liked.hasLoaded || !liked.items.isEmpty {
        let tracks = liked.items
        let hasPlayable = tracks.contains(where: app.canPlay)
        DetailPager(palette: .brand) {
          HeroPage(
            title: "Liked Songs", subtitle: subtitle, palette: .brand, canPlay: hasPlayable,
            download: (.liked, likedSongsId), play: { app.play(tracks, context: .liked) }, menu: .liked()
          ) {
            LikedSongsTile(cornerRadius: 0)
          }
        } content: {
          if let error = liked.error, tracks.isEmpty {
            List { EmptyStateView.loadFailed(error) { Task { await liked.load(app, refresh: true) } }.listRowBackground(Color.clear) }
          } else {
            SongsPage(
              tracks: tracks, rowIDs: tracks.map(\.id), hasPlayable: hasPlayable, context: .liked, download: (.liked, likedSongsId, "Liked Songs"),
              footer: liked.hasMore ? [] : [plural(tracks.count, "song")],
              empty: ("No liked songs yet", "Tap the heart on a song and it’s saved here."), paged: liked
            )
            .refreshable { await liked.load(app, refresh: true) }
          }
        }
      } else {
        HeroSkeleton()
      }
    }
    .task { await liked.load(app) }
  }

  private var subtitle: String {
    liked.hasMore || liked.items.isEmpty ? "Playlist" : plural(liked.items.count, "song")
  }
}
