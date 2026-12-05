import SwiftUI

/// An album. A working stub until the designed page replaces it: its songs, play, shuffle, download.
struct AlbumView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var album = Loader<AlbumDetail>()

  var body: some View {
    List {
      if let album = album.value {
        HStack(spacing: 8) {
          CoverView(artwork: album.artwork, points: 52, cornerRadius: 8).frame(width: 52, height: 52)
          VStack(alignment: .leading, spacing: 1) {
            Text(album.title).font(.headline).lineLimit(2)
            Text(album.artistCredit).font(.footnote).foregroundStyle(Theme.secondary).lineLimit(1)
          }
        }
        .listRowBackground(Color.clear)
        PlayShuffleRow(tracks: album.tracks, context: .album(album.summary))
        ForEach(Array(album.tracks.enumerated()), id: \.element.id) { index, track in
          Button { app.play(album.tracks, from: index, context: .album(album.summary)) } label: {
            SongRow(track: track, leading: .number(track.position), showsSubtitle: track.artistCredit != album.artistCredit)
          }
          .actionMenu(.track(track, shownOn: MenuSubject.ShownOn(albumId: album.id)))
          .accessibilityIdentifier("track-\(index)")
        }
        DownloadRow(kind: .album, id: album.id, title: album.title)
      }
      ListLoadState(loader: album) { await album.load(app, .album(id), refresh: true) }
    }
    .navigationTitle(album.value?.title ?? "Album")
    .toolbar {
      if let value = album.value {
        ToolbarItem(placement: .bottomBar) { HStack { Spacer(); MenuButton(.album(value.summary)) } }
      }
    }
    .task { await album.load(app, .album(id)) }
  }
}
