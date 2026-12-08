import SwiftUI

/**
 * Liked Songs: the songs the user hearted, newest first, as a playlist's page with Squirmy's
 * lavender heart for a cover. It pages in its songs, so thousands stay smooth; offline it
 * shows what was saved, and a download plays without a connection.
 */
struct LikedSongsView: View {
  @Environment(AppModel.self) private var app
  @State private var liked = PagedLoader<TrackSummary> { .likedTracks(limit: 100, cursor: $0) }

  var body: some View {
    Group {
      if liked.hasLoaded || !liked.items.isEmpty {
        DetailPager(palette: .brand) {
          HeroPage(
            title: "Liked Songs", subtitle: subtitle, palette: .brand, canPlay: liked.items.contains(where: app.canPlay),
            download: (.liked, likedSongsId), play: { app.play(liked.items, context: .liked) }, menu: .liked()
          ) {
            LikedSongsTile(cornerRadius: 0)
          }
        } content: {
          if let error = liked.error, liked.items.isEmpty {
            List { EmptyStateView.loadFailed(error) { Task { await liked.load(app, refresh: true) } }.listRowBackground(Color.clear) }
          } else {
            SongsPage(
              items: liked.items.map { ($0.id, $0) }, context: .liked, download: (.liked, likedSongsId, "Liked Songs"),
              footer: liked.hasMore ? [] : [plural(liked.items.count, "song")],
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
