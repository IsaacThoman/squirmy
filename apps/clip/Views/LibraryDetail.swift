import SwiftUI

struct JamLikedSongs: View {
  @EnvironmentObject private var client: JamClient
  private var source = JamListSource()

  var body: some View {
    JamPaged(load: { try await $0.songs(liked: true, sort: .recent, cursor: $1) }) { songs, footer in
      let selection = JamSelection(tracks: songs, context: .liked)
      GeometryReader { bounds in
        songList(selection, width: bounds.size.width, footer: footer)
      }
      .background { JamBackdrop(artwork: .jamLikedBackdrop) }
      .environment(\.jamArtworkPage, true)
      .toolbar(.visible, for: .navigationBar)
      .toolbarBackground(.hidden, for: .navigationBar)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if !songs.isEmpty {
          ToolbarItem(placement: .navigationBarTrailing) {
            Menu {
              JamPlayActions(selection: footer.complete ? selection : nil, resolve: { try await $0.likedSelection() })
            } label: { Image(systemName: "ellipsis") }
            .menuOrder(.fixed)
            .accessibilityLabel("Liked Songs Options")
          }
        }
      }
    }
  }

  private func songList(_ selection: JamSelection, width: CGFloat, footer: JamPageFooter) -> some View {
    var content = JamListContent()
    content.addSongs(selection, source: source, slot: "header")
    content.addSection("footer", slot: "footer")
    let message = client.canEditLibrary ? "Tap a heart to save a song to \(client.hostLibrary)." : ""
    return JamNativeList(content: content, slots: [
      "header": AnyView(JamListHeader(item: .liked(playedAt: nil, pinned: false), width: width)),
      "footer": footer.complete
        ? AnyView(JamListFooter(count: selection.tracks.count, durationMs: selection.tracks.reduce(0) { $0 + $1.durationMs },
                                empty: "No Liked Songs Yet", message: message))
        : AnyView(footer)
    ], onEnd: footer.loadMore)
  }
}

/// Keep the same artwork-first, inline layout as the album page.
struct JamListHeader: View {
  let item: LibraryItem
  let width: CGFloat
  var byline: String?
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  private var ink = CatalogInk()

  var body: some View {
    let centered = type.isAccessibilitySize
    let wide = width >= 700 && !centered
    let layout = centered ? AnyLayout(VStackLayout(spacing: 21)) : AnyLayout(HStackLayout(spacing: wide ? 28 : 16))
    let art = JamLibraryArt(item: item, size: jamCollectionCoverSide(width, centered: centered))
      .shadow(color: .black.opacity(0.28), radius: 14, y: 6)
    layout {
      if case .playlist(let playlist, _, _) = item, let first = playlist.artworks.first {
        CoverButton(artwork: first, title: playlist.name, artworks: playlist.artworks) { art }
      } else {
        art
      }
      VStack(alignment: centered ? .center : .leading, spacing: 8) {
        Text(item.jamTitle)
          .font(.system(size: (wide ? 34 : (centered ? 28 : 24)) * scale, weight: .bold))
          .tracking(-0.4).foregroundStyle(ink.text)
          .accessibilityAddTraits(.isHeader)
        if let byline {
          Text(byline).font(wide ? .title2 : .body).foregroundStyle(ink.text)
        }
        Text(item.jamByline)
          .font(wide ? .subheadline.weight(.semibold) : .footnote.weight(.semibold))
          .foregroundStyle(ink.muted)
      }
      .fixedSize(horizontal: false, vertical: true)
      .multilineTextAlignment(centered ? .center : .leading)
    }
    .frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
    .padding(.horizontal, 22).padding(.top, centered ? 6 : 8).padding(.bottom, 22)
  }
}

struct JamListFooter: View {
  let count: Int
  let durationMs: Int
  var empty = "No Songs Yet"
  var message = ""
  private var ink = CatalogInk()

  var body: some View {
    if count == 0 {
      RemoteEmpty(title: empty, symbol: "music.note.list", message: message)
    } else {
      Text(jamSongTotal(count, durationMs))
        .font(.footnote).foregroundStyle(ink.quiet)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 22).padding(.top, 18)
    }
  }
}

/// Keep navigation and scroll position intact when the host edits a playlist
/// or another guest changes a heart on the current page.
private struct JamLibraryDetail<Value, Content: View>: View {
  let load: (JamAPI) async throws -> Value
  var preview: JamBrowsePreview?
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
      } else if let item = preview?.summary(at: client.libraryRevision) {
        GeometryReader { JamCollectionPreview(item: item, bounds: $0.size) }
          .environment(\.jamArtworkPage, true)
          .background { JamBackdrop(artwork: item.previewArtwork) }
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
  var preview: JamBrowsePreview?
  private var source = JamListSource()

  var body: some View {
    JamLibraryDetail(load: { try await $0.mix(id) }, preview: preview) { detail, width in
      let mix = detail.summary
      let selection = JamSelection(tracks: detail.tracks, context: .mix(mix))
      JamNativeList(content: songs(selection), slots: [
        "header": AnyView(JamListHeader(item: .mix(mix, playedAt: nil, pinned: false), width: width)),
        "footer": AnyView(JamListFooter(count: detail.tracks.count, durationMs: mix.durationMs))
      ])
      .background { JamBackdrop(artwork: mix.artworks.first ?? .jamEmptyBackdrop) }
      .toolbar {
        if !mix.custom {
          ToolbarItem(placement: .navigationBarTrailing) { JamHeart(item: .mix(mix)) }
        }
        ToolbarItem(placement: .navigationBarTrailing) {
          Menu { JamPlayActions(selection: selection) } label: { Image(systemName: "ellipsis") }
            .menuOrder(.fixed)
            .accessibilityLabel("Mix Options")
        }
      }
    }
  }

  private func songs(_ selection: JamSelection) -> JamListContent {
    var content = JamListContent()
    content.addSongs(selection, source: source, slot: "header")
    content.addSection("footer", slot: "footer")
    return content
  }
}

struct JamPlaylistPage: View {
  let id: String
  var preview: JamBrowsePreview?

  var body: some View {
    JamLibraryDetail(load: { try await $0.playlist(id) }, preview: preview) { playlist, width in
      JamPlaylistRows(playlist: playlist, width: width)
    }
  }
}

private struct JamPlaylistRows: View {
  let playlist: JamPlaylist
  let width: CGFloat
  @EnvironmentObject private var client: JamClient
  private var source = JamListSource()
  @State private var draft: JamPlaylistDraft?
  @State private var writing = false

  private var editable: Bool { playlist.editable && client.canEditLibrary }
  private var editing: Bool { editable && draft != nil }

  var body: some View {
    let original = playlist.items ?? []
    let activeDraft = editable ? draft : nil
    let rows = activeDraft?.rows ?? original
    let summary = activeDraft?.preview(playlist.summary) ?? playlist.summary
    let selection = JamSelection(tracks: rows.map(\.track), context: .playlist(summary))
    JamNativeList(content: songs(rows, selection: selection), slots: [
      "header": AnyView(JamListHeader(item: .playlist(summary, playedAt: nil, pinned: false), width: width)),
      "footer": AnyView(JamListFooter(count: rows.count, durationMs: playlist.durationMs,
                                     message: editable ? "Choose Add to Playlist from a song’s menu to put it here." : ""))
    ], editing: editing, onMove: { move in
      guard editing, !writing, move.section == "songs" else { return }
      draft?.move(move.item, after: move.after)
    })
    .background { JamBackdrop(artwork: summary.artworks.first ?? .jamEmptyBackdrop) }
    .navigationBarBackButtonHidden(editing)
    .toolbar(editing ? .hidden : .automatic, for: .tabBar)
    .preference(key: JamHideAccessory.self, value: editing)
    .onChange(of: editable) { if !editable { draft = nil } }
    .onChange(of: original.map(\.itemId)) {
      guard editing, !writing else { return }
      draft = nil
      client.notice = "The playlist changed. Try reordering it again."
    }
    .toolbar {
      if editing {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", systemImage: "xmark") { draft = nil }.labelStyle(.iconOnly).disabled(writing)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Done", systemImage: "checkmark", action: save)
            .labelStyle(.iconOnly).buttonStyle(.borderedProminent).tint(.jamAccent).disabled(writing)
        }
      } else {
        ToolbarItem(placement: .navigationBarTrailing) {
          Menu {
            JamPlayActions(selection: selection)
            if editable && rows.count > 1 {
              Button { draft = JamPlaylistDraft(rows) } label: { Label("Reorder Songs", systemImage: "arrow.up.arrow.down") }
            }
          } label: { Image(systemName: "ellipsis") }
          .menuOrder(.fixed)
          .accessibilityLabel("Playlist Options")
          .disabled(writing)
        }
      }
    }
  }

  private func songs(_ rows: [PlaylistItem], selection: JamSelection) -> JamListContent {
    var content = JamListContent()
    content.addSongs(selection, source: source, slot: "header", ids: rows.map(\.itemId), reorder: editing && !writing,
                     remove: editable && !editing && !writing ? { index in remove(rows[index]) } : nil)
    content.addSection("footer", slot: "footer")
    return content
  }

  private func save() {
    guard editable, !writing, let moves = draft?.moves, !moves.isEmpty else { draft = nil; return }
    writing = true
    Task {
      _ = await client.editLibrary { api in
        for move in moves {
          guard client.canEditLibrary else { break }
          try await api.move(move, in: playlist.id)
        }
      }
      draft = nil
      writing = false
    }
  }

  private func remove(_ item: PlaylistItem) {
    guard editable && !editing && !writing else { return }
    writing = true
    Task {
      _ = await client.editLibrary { try await $0.remove(item.itemId, from: playlist.id) }
      writing = false
    }
  }
}
