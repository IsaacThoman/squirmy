import SwiftUI

/// An artist. A working stub until the designed page replaces it: radio, top songs, releases.
struct ArtistView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var artist = Loader<ArtistDetail>()

  var body: some View {
    List {
      if let artist = artist.value {
        VStack(spacing: 6) {
          CoverView(artwork: artist.image, points: 80, circle: true, symbol: "music.mic").frame(width: 80, height: 80)
          Text(artist.name).font(.headline).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
        if artist.radio {
          Button { Task { await app.startRadio(.artist(artist.id)) } } label: { NavigationRow(title: "Start radio", symbol: "dot.radiowaves.left.and.right") }
        }
        if !artist.topTracks.isEmpty {
          Section("Top Songs") {
            ForEach(Array(artist.topTracks.enumerated()), id: \.element.id) { index, track in
              Button { app.play(artist.topTracks, from: index, context: .artist(artist.summary)) } label: { SongRow(track: track, showsSubtitle: false) }
                .actionMenu(.track(track, shownOn: MenuSubject.ShownOn(artistId: artist.id)))
            }
          }
        }
        if let latest = artist.latestRelease {
          Section("Latest Release") {
            NavigationLink(value: Route.album(latest.id)) {
              HStack(spacing: 8) {
                CoverView(artwork: latest.artwork, points: 34, cornerRadius: Theme.thumbRadius).frame(width: 34, height: 34)
                Text(latest.title).lineLimit(2)
              }
            }
            .actionMenu(.album(latest))
          }
        }
      }
      ListLoadState(loader: artist) { await artist.load(app, .artist(id), refresh: true) }
    }
    .navigationTitle(artist.value?.name ?? "Artist")
    .toolbar {
      if let value = artist.value {
        ToolbarItem(placement: .bottomBar) { HStack { Spacer(); MenuButton(.artist(value.summary)) } }
      }
    }
    .task { await artist.load(app, .artist(id)) }
  }
}
