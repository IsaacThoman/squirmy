import SwiftUI

/// A playlist. A working stub until the designed page replaces it.
struct PlaylistView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var playlist = Loader<PlaylistDetail>()

  var body: some View {
    List {
      if let playlist = playlist.value {
        PlayShuffleRow(tracks: playlist.tracks, context: .playlist(playlist.summary))
        ForEach(Array(playlist.tracks.enumerated()), id: \.offset) { index, track in
          Button { app.play(playlist.tracks, from: index, context: .playlist(playlist.summary)) } label: { SongRow(track: track) }
            .actionMenu(.track(track))
        }
        DownloadRow(kind: .playlist, id: playlist.id, title: playlist.summary.name)
      }
      ListLoadState(loader: playlist) { await playlist.load(app, .playlist(id), refresh: true) }
    }
    .navigationTitle(playlist.value?.summary.name ?? "Playlist")
    .toolbar {
      if let value = playlist.value {
        ToolbarItem(placement: .bottomBar) { HStack { Spacer(); MenuButton(.playlist(value.summary)) } }
      }
    }
    .task { await playlist.load(app, .playlist(id)) }
  }
}
