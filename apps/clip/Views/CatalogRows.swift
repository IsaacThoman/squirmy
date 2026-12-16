import SwiftUI

struct SongRow: View {
  let selection: JamSelection
  let index: Int
  var note: String?
  var number: Int?
  @EnvironmentObject private var client: JamClient
  @Environment(\.openJamPage) private var open

  var body: some View {
    let song = selection.tracks[index]
    HStack(spacing: 0) {
      Button { play() } label: {
        JamSongLine(track: song, note: song.playableInJam ? note : "Unavailable", number: number)
      }
      .disabled(!song.playableInJam)
      Menu {
        if song.playableInJam {
          Section {
            Button { play() } label: { Label("Play Now", systemImage: "play.fill") }
            JamAddButtons(tracks: [.init(track: song)])
            if song.id == client.live?.state.current?.trackId, selection.tracks.count > 1 {
              Button { play(continuing: true) } label: { Label("Continue from Here", systemImage: "play.square.stack") }
            }
          }
        }
        if let album = song.album, number == nil {
          Button { open(.album(album.id)) } label: { Label("Go to Album", systemImage: "square.stack") }
        }
        ForEach(song.artists) { artist in
          Button { open(.artist(artist.id)) } label: { Label(artist.name, systemImage: "person.crop.circle") }
        }
      } label: {
        Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .accessibilityLabel("Options for \(song.title)")
      .menuOrder(.fixed)
    }
    .buttonStyle(.plain)
    .swipeActions(edge: .leading, allowsFullSwipe: true) {
      if song.playableInJam { JamAddButtons(tracks: [.init(track: song)]) }
    }
  }

  private func play(continuing: Bool = false) {
    if let command = selection.play(index, continuing: continuing) { client.send(command) }
  }
}

struct JamAddButtons: View {
  let tracks: [QueueSeed]
  @EnvironmentObject private var client: JamClient

  var body: some View {
    Button { client.send(.enqueue(tracks: tracks, placement: .next)) } label: {
      Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
    }
    .tint(.jamAccent)
    Button { client.send(.enqueue(tracks: tracks, placement: .last)) } label: {
      Label("Add to Queue", systemImage: "text.append")
    }
    .tint(.indigo)
  }
}

struct ArtistRow: View {
  let artist: ArtistSummary
  var body: some View {
    NavigationLink(value: JamPage.artist(artist.id)) {
      HStack(spacing: 12) {
        JamCover(artwork: artist.image, artist: true).frame(width: 48, height: 48)
        VStack(alignment: .leading, spacing: 2) {
          Text(artist.name)
          Text("Artist").font(.subheadline).foregroundStyle(.secondary)
        }
        .lineLimit(1)
      }
    }
  }
}

struct AlbumRow: View {
  let album: AlbumSummary
  var body: some View {
    NavigationLink(value: JamPage.album(album.id)) {
      HStack(spacing: 12) {
        JamCover(artwork: album.artwork).frame(width: 48, height: 48)
        VStack(alignment: .leading, spacing: 2) {
          Text(album.title)
          Text("\(albumTypeLabel(album.type)) · \(album.artistCredit)").font(.subheadline).foregroundStyle(.secondary)
        }
        .lineLimit(1)
      }
    }
  }
}
