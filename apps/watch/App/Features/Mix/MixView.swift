import SwiftUI

/// A mix. A working stub until the designed page replaces it.
struct MixView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var mix = Loader<MixDetail>()

  var body: some View {
    List {
      if let mix = mix.value {
        PlayShuffleRow(tracks: mix.tracks, context: .mix(mix.summary))
        ForEach(Array(mix.tracks.enumerated()), id: \.offset) { index, track in
          Button { app.play(mix.tracks, from: index, context: .mix(mix.summary)) } label: { SongRow(track: track) }
            .actionMenu(.track(track))
        }
        DownloadRow(kind: .mix, id: mix.id, title: mix.summary.name)
      }
      ListLoadState(loader: mix) { await mix.load(app, .mix(id), refresh: true) }
    }
    .navigationTitle(mix.value?.summary.name ?? "Mix")
    .task { await mix.load(app, .mix(id)) }
  }
}
