import SwiftUI

private struct JamDetail<Item: Decodable & Sendable, Content: View>: View {
  let load: (JamAPI, Bool) async throws -> Item
  let pending: KeyPath<Item, Bool?>
  @ViewBuilder let content: (Item) -> Content
  @EnvironmentObject private var client: JamClient
  @State private var value: Item?
  @State private var failed = false
  @State private var retry = 0

  var body: some View {
    List {
      if let value {
        content(value)
        if failed {
          Button("Try Again") { retry += 1 }
        } else if value[keyPath: pending] == true {
          ProgressView().frame(maxWidth: .infinity)
        }
      }
    }
    .listStyle(.plain)
    .navigationBarTitleDisplayMode(.inline)
    .overlay {
      if value == nil {
        if failed {
          RemoteEmpty(title: "Can’t Load Music", symbol: "music.note", message: "Try again in a moment.") {
            Button("Retry") { retry += 1 }
          }
        } else { ProgressView() }
      }
    }
    .task(id: retry) {
      if let value, value[keyPath: pending] != true { return }
      failed = false
      do {
        repeat {
          let result = try await load(client.api, value != nil)
          try Task.checkCancellation()
          value = result
        } while value?[keyPath: pending] == true
      } catch { if !Task.isCancelled { failed = true } }
    }
  }
}

private struct CollectionButtons: View {
  let selection: JamSelection
  @EnvironmentObject private var client: JamClient

  var body: some View {
    let tracks = selection.seeds
    if !tracks.isEmpty {
      HStack(spacing: 10) {
        Button { play(false) } label: {
          Label("Play", systemImage: "play.fill").foregroundStyle(.white).frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        Button { play(true) } label: {
          Label("Shuffle", systemImage: "shuffle").frame(maxWidth: .infinity)
        }
        Menu {
          JamAddButtons(tracks: tracks)
        } label: {
          Image(systemName: "ellipsis").frame(minWidth: 20)
        }
        .accessibilityLabel("Queue Options")
      }
      .lineLimit(1)
      .fontWeight(.semibold)
      .buttonStyle(.bordered)
      .controlSize(.large)
      .padding(.top, 8)
    }
  }

  private func play(_ shuffle: Bool) {
    if let command = selection.play(shuffle: shuffle) { client.send(command) }
  }
}

struct JamAlbum: View {
  let id: String

  var body: some View {
    JamDetail(load: { try await $0.album(id, wait: $1) }, pending: \AlbumDetail.detailPending) { album in
      let selection = JamSelection(tracks: album.tracks, context: .album(album.summary))
      VStack(spacing: 6) {
        JamCover(artwork: album.artwork, size: 600, radius: 12)
          .frame(maxWidth: 246).shadow(color: .black.opacity(0.15), radius: 10, y: 6)
          .padding(.bottom, 12)
        Text(album.title).font(.title2.bold())
        if let artist = album.artists.first {
          ButtonLink(page: .artist(artist.id), label: album.artistCredit)
        } else {
          Text(album.artistCredit).font(.title3)
        }
        Text(releaseSubtitle(year: album.year, type: album.type)).font(.subheadline).foregroundStyle(.secondary)
        CollectionButtons(selection: selection)
      }
      .frame(maxWidth: .infinity)
      .multilineTextAlignment(.center)
      .listRowSeparator(.hidden)
      ForEach(album.discs.indices, id: \.self) { discIndex in
        let disc = album.discs[discIndex]
        let offset = album.discs.prefix(discIndex).reduce(0) { $0 + $1.tracks.count }
        Section {
          ForEach(disc.tracks.indices, id: \.self) { index in
            SongRow(selection: selection, index: offset + index, number: disc.tracks[index].position ?? index + 1)
          }
        } header: {
          if album.discs.count > 1 { Text(disc.title ?? "Disc \(disc.disc)") }
        }
      }
      if album.trackCount > 0 {
        Text(songCountLabel(album.trackCount, durationMs: album.durationMs))
          .font(.footnote).foregroundStyle(.secondary).listRowSeparator(.hidden)
      }
      if !album.versions.isEmpty {
        AlbumShelf(title: "Other Versions", albums: album.versions)
      }
      if let more = album.moreBy, !more.albums.isEmpty {
        AlbumShelf(title: "More by \(more.artist.name)", albums: more.albums, page: .artist(more.artist.id))
      }
    }
  }
}

private struct ButtonLink: View {
  let page: JamPage
  let label: String

  var body: some View {
    NavigationLink(value: page) { Text(label).font(.title3).foregroundStyle(Color.jamAccent) }
      .buttonStyle(.plain)
  }
}

struct JamArtist: View {
  let id: String

  var body: some View {
    JamDetail(load: { try await $0.artist(id, wait: $1) }, pending: \ArtistDetail.detailPending) { artist in
      let selection = JamSelection(tracks: artist.topTracks, context: .artist(artist.summary))
      VStack(spacing: 8) {
        JamCover(artwork: artist.image ?? artist.topTracks.first?.album?.artwork, size: 600, artist: true)
          .frame(maxWidth: 210)
          .padding(.bottom, 8)
        Text(artist.name).font(.title.bold())
        if let note = artist.disambiguation { Text(note).font(.subheadline).foregroundStyle(.secondary) }
        CollectionButtons(selection: selection)
      }
      .frame(maxWidth: .infinity)
      .multilineTextAlignment(.center)
      .listRowSeparator(.hidden)
      if !artist.topTracks.isEmpty {
        Section("Top Songs") {
          ForEach(artist.topTracks.indices, id: \.self) { index in
            SongRow(selection: selection, index: index)
          }
        }
      }
      ForEach(artist.sections, id: \.key) { section in
        if section.total > 0 {
          AlbumShelf(title: section.title, albums: section.items,
                     page: section.total > section.items.count ? .releases(artist.id, section.key, section.title) : nil)
        }
      }
      if !artist.similar.isEmpty {
        Section("Similar Artists") {
          ForEach(artist.similar) { item in ArtistRow(artist: item) }
        }
      }
      if let bio = artist.bio, !bio.isEmpty {
        Section("About") { Text(bio).font(.body).textSelection(.enabled) }
      }
    }
  }
}

private struct AlbumShelf: View {
  let title: String
  let albums: [AlbumSummary]
  var page: JamPage?

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let page {
        NavigationLink(value: page) {
          HStack {
            Text(title).font(.title3.bold())
            Image(systemName: "chevron.right").font(.subheadline.bold()).foregroundStyle(.secondary)
          }
        }
        .buttonStyle(.plain)
      } else { Text(title).font(.title3.bold()) }
      ScrollView(.horizontal, showsIndicators: false) {
        LazyHStack(alignment: .top, spacing: 12) {
          ForEach(albums) { album in
            NavigationLink(value: JamPage.album(album.id)) {
              VStack(alignment: .leading, spacing: 4) {
                JamCover(artwork: album.artwork, size: 300)
                Text(album.title).font(.subheadline)
                Text(releaseSubtitle(year: album.year, type: album.type)).font(.caption).foregroundStyle(.secondary)
              }
              .frame(width: 144)
              .lineLimit(1)
            }
            .buttonStyle(.plain)
          }
        }
      }
    }
    .padding(.vertical, 8)
    .listRowSeparator(.hidden)
  }
}

struct JamReleases: View {
  let id: String
  let section: ArtistSectionKey
  let title: String
  @EnvironmentObject private var client: JamClient
  @State private var albums: [AlbumSummary] = []
  @State private var cursor: String?
  @State private var load = 0
  @State private var completed: Int?
  @State private var loading = true
  @State private var failed = false

  var body: some View {
    List {
      ForEach(albums) { album in AlbumRow(album: album) }
      if loading {
        ProgressView().frame(maxWidth: .infinity)
      } else if failed || cursor != nil {
        Button(failed ? "Try Again" : "Show More") { load += 1 }
      }
    }
    .listStyle(.plain)
    .navigationTitle(title)
    .task(id: load) {
      guard completed != load else { return }
      failed = false
      loading = true
      do {
        let response = try await client.api.releases(id, section: section, cursor: cursor)
        try Task.checkCancellation()
        let seen = Set(albums.map(\.id))
        albums += response.items.filter { !seen.contains($0.id) }
        cursor = response.nextCursor
        completed = load
      } catch {
        guard !Task.isCancelled else { return }
        failed = true
      }
      loading = false
    }
  }
}
