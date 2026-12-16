import SwiftUI

struct JamLibrarySongs: View {
  let liked: Bool
  var sort = JamLibrarySort.recent
  var query = ""
  @EnvironmentObject private var client: JamClient

  var body: some View {
    JamPaged(load: { try await $0.songs(liked: liked, sort: sort, cursor: $1) }) { songs, footer in
      let matching = songs.filter { query.isEmpty || $0.title.localizedStandardContains(query) || $0.artistCredit.localizedStandardContains(query) }
      let selection = JamSelection(tracks: matching, context: liked ? .liked : .init(type: .other, title: "Songs"))
      GeometryReader { bounds in
        List {
          if liked {
            JamListHeader(item: .liked(playedAt: nil, pinned: false), width: bounds.size.width)
          }
          ForEach(Array(matching.enumerated()), id: \.element.id) { index, _ in
            SongRow(selection: selection, index: index)
          }
          if matching.isEmpty && footer.complete {
            RemoteEmpty(title: query.isEmpty ? (liked ? "No Liked Songs Yet" : "No Songs Yet") : "No Results",
                        symbol: liked ? "heart" : "music.note",
                        message: query.isEmpty && liked && client.canEditLibrary ? "Tap a heart to save a song to \(client.hostLibrary)." : "")
              .catalogRow()
          } else if liked && footer.complete {
            JamListFooter(count: songs.count, durationMs: songs.reduce(0) { $0 + $1.durationMs })
          }
          footer
        }
        .catalogList()
      }
      .toolbar(liked ? .visible : .hidden, for: .navigationBar)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if liked && !songs.isEmpty {
          ToolbarItem(placement: .navigationBarTrailing) {
            Menu {
              JamPlayActions(selection: footer.complete ? selection : nil, resolve: { try await $0.likedSelection() })
            } label: { Image(systemName: "ellipsis") }
            .accessibilityLabel("Liked Songs Options")
          }
        }
      }
    }
  }
}

/// Keep the same artwork-first, inline layout as the album page.
private struct JamListHeader: View {
  let item: LibraryItem
  let width: CGFloat
  @EnvironmentObject private var client: JamClient
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  private var ink = CatalogInk()

  var body: some View {
    let centered = type.isAccessibilitySize
    let wide = width >= 700 && !centered
    let layout = centered ? AnyLayout(VStackLayout(spacing: 21)) : AnyLayout(HStackLayout(spacing: wide ? 28 : 16))
    layout {
      JamLibraryArt(item: item, size: jamCollectionCoverSide(width, centered: centered))
        .shadow(color: .black.opacity(0.28), radius: 14, y: 6)
      VStack(alignment: centered ? .center : .leading, spacing: 8) {
        Text(item.jamTitle)
          .font(.system(size: (wide ? 34 : (centered ? 28 : 24)) * scale, weight: .bold))
          .tracking(-0.4).foregroundStyle(ink.text)
          .accessibilityAddTraits(.isHeader)
        Text(client.hostLibrary)
          .font(wide ? .subheadline.weight(.semibold) : .footnote.weight(.semibold))
          .foregroundStyle(ink.muted)
      }
      .fixedSize(horizontal: false, vertical: true)
      .multilineTextAlignment(centered ? .center : .leading)
    }
    .frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
    .padding(.horizontal, 22).padding(.top, centered ? 12 : 8).padding(.bottom, 18).catalogRow()
  }
}

private struct JamListFooter: View {
  let count: Int
  let durationMs: Int
  private var ink = CatalogInk()

  var body: some View {
    Text(jamSongTotal(count, durationMs))
      .font(.footnote).foregroundStyle(ink.quiet)
      .padding(.horizontal, 22).padding(.top, 18).catalogRow()
  }
}

/// Keep navigation and scroll position intact when the host edits a playlist
/// or another guest changes a heart on the current page.
private struct JamLibraryDetail<Value, Content: View>: View {
  let load: (JamAPI) async throws -> Value
  @ViewBuilder let content: (Value, CGFloat) -> Content
  @EnvironmentObject private var client: JamClient
  @Environment(\.dismiss) private var dismiss
  @State private var value: Value?
  @State private var failed = false
  @State private var attempt = 0

  var body: some View {
    Group {
      if failed {
        RemoteEmpty(title: "Can’t Load Music", symbol: "music.note.list",
                    message: "This collection may have changed.") {
          Button("Try Again") { attempt += 1 }
        }
      } else if let value {
        GeometryReader { content(value, $0.size.width) }
          .environment(\.jamArtworkPage, true)
      } else { ProgressView() }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.visible, for: .navigationBar)
    .toolbarBackground(.hidden, for: .navigationBar)
    .tint(.primary)
    .task(id: [client.libraryRevision, attempt]) {
      failed = false
      do {
        let next = try await load(client.api)
        try Task.checkCancellation()
        value = next
      } catch let failure as JamFailure where failure.code == "mix_not_found" || failure.code == "playlist_not_found" {
        // Someone removed the collection while this page was open. Its songs
        // are no longer part of the shared Library and a retry won't help.
        if !Task.isCancelled { dismiss() }
      } catch {
        if !Task.isCancelled { failed = true }
      }
    }
  }
}

struct JamMixPage: View {
  let id: String

  var body: some View {
    JamLibraryDetail(load: { try await $0.mix(id) }) { detail, width in
      let mix = detail.summary
      let selection = JamSelection(tracks: detail.tracks, context: .mix(mix))
      List {
        JamListHeader(item: .mix(mix, playedAt: nil, pinned: false), width: width)
        ForEach(selection.tracks.indices, id: \.self) { index in
          SongRow(selection: selection, index: index)
        }
        if selection.tracks.isEmpty {
          RemoteEmpty(title: "No Songs Yet", symbol: "waveform", message: "").catalogRow()
        } else {
          JamListFooter(count: detail.tracks.count, durationMs: mix.durationMs)
        }
      }
      .catalogList()
      .background { JamBackdrop(artwork: mix.artworks.first) }
      .toolbar {
        if !mix.custom {
          ToolbarItem(placement: .navigationBarTrailing) { JamHeart(item: .mix(mix)) }
        }
        ToolbarItem(placement: .navigationBarTrailing) {
          Menu { JamPlayActions(selection: selection) } label: { Image(systemName: "ellipsis") }
            .accessibilityLabel("Mix Options")
        }
      }
    }
  }
}

struct JamPlaylistPage: View {
  let id: String

  var body: some View {
    JamLibraryDetail(load: { try await $0.playlist(id) }) { playlist, width in
      JamPlaylistRows(playlist: playlist, width: width)
    }
  }
}

private struct JamPlaylistRows: View {
  let playlist: JamPlaylist
  let width: CGFloat
  @EnvironmentObject private var client: JamClient
  @State private var editing = false
  @State private var writing = false

  private var editable: Bool { playlist.editable && client.canEditLibrary }

  var body: some View {
    let rows = playlist.items ?? []
    let selection = JamSelection(tracks: rows.map(\.track), context: .playlist(playlist.summary))
    List {
      JamListHeader(item: .playlist(playlist.summary, playedAt: nil, pinned: false), width: width)
      ForEach(Array(rows.enumerated()), id: \.element.itemId) { index, item in
        SongRow(selection: selection, index: index,
                remove: editable && !writing ? { remove(item) } : nil)
      }
      .onMove(perform: editing && editable && !writing ? move : nil)
      if rows.isEmpty {
        RemoteEmpty(title: "No Songs Yet", symbol: "music.note.list",
                    message: editable ? "Choose Add to Playlist from a song’s menu to put it here." : "")
          .catalogRow()
      } else {
        JamListFooter(count: rows.count, durationMs: playlist.durationMs)
      }
    }
    .catalogList()
    .environment(\.editMode, .constant(editing && editable ? .active : .inactive))
    .background { JamBackdrop(artwork: playlist.artworks.first) }
    .onChange(of: editable) { if !$0 { editing = false } }
    .toolbar {
      ToolbarItem(placement: .navigationBarTrailing) {
        if editing && editable {
          Button("Done") { editing = false }.fontWeight(.semibold)
        } else {
          Menu {
            JamPlayActions(selection: selection)
            if editable && rows.count > 1 {
              Button { editing = true } label: { Label("Reorder Songs", systemImage: "arrow.up.arrow.down") }
            }
          } label: { Image(systemName: "ellipsis") }
          .accessibilityLabel("Playlist Options")
        }
      }
    }
  }

  private func move(_ from: IndexSet, _ to: Int) {
    guard let edit = JamPlaylistMove.drop(playlist.items ?? [], from: from, to: to) else { return }
    change { try await $0.move(edit, in: playlist.id) }
  }

  private func remove(_ item: PlaylistItem) {
    change { try await $0.remove(item.itemId, from: playlist.id) }
  }

  private func change(_ edit: @escaping (JamAPI) async throws -> Void) {
    guard editable && !writing else { return }
    writing = true
    Task {
      _ = await client.editLibrary(edit)
      writing = false
    }
  }
}
