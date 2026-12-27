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
      .jamPageChrome {
        if !songs.isEmpty {
          JamPageMenu(label: "Liked Songs Options") {
            JamPlayActions(selection: footer.complete ? selection : nil, resolve: { try await $0.likedSelection() })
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
        : (selection.tracks.isEmpty && footer.loading ? AnyView(JamSkeletonRows()) : AnyView(footer))
    ], onEnd: footer.loadMore)
  }
}

/// Keep the same artwork-first, inline layout as the album page.
struct JamListHeader: View {
  let item: LibraryItem
  let width: CGFloat
  var byline: String?
  var info: String?
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var fontScale: CGFloat = 1
  private var ink = CatalogInk()

  var body: some View {
    let centered = type.isAccessibilitySize
    let layout = JamCollectionLayout(width: width, centered: centered)
    let scale = min(1.3, fontScale)
    let wide = layout.wide
    let artists = byline ?? mixArtists
    let art = JamLibraryArt(item: item, size: layout.side)
      .shadow(color: .black.opacity(0.28), radius: 14, y: 6)
    layout.header(item.jamTitle, artist: artists, scale: scale) {
      if case .playlist(let playlist, _, _) = item, let first = playlist.artworks.first {
        CoverButton(artwork: first, title: playlist.name, artworks: playlist.artworks) { art }
      } else {
        art.background(JamArtworkSource())
      }
      VStack(alignment: centered ? .center : .leading, spacing: 0) {
        Text(item.jamTitle)
          .font(.system(size: (wide ? 34 : (centered ? 28 : 24)) * scale, weight: .bold))
          .tracking(-0.4).foregroundStyle(ink.text)
          .accessibilityAddTraits(.isHeader)
        if let artists {
          Text(artists)
            .font(.system(size: (wide ? 22 : (centered ? 20 : 18)) * scale))
            .lineLimit(2).foregroundStyle(ink.text).padding(.top, 3)
        }
        Text(info ?? (mixArtists == nil ? item.jamByline : "Mix"))
          .font(wide ? .subheadline.weight(.semibold) : .footnote.weight(.semibold))
          .foregroundStyle(ink.muted).padding(.top, 8)
      }
      .fixedSize(horizontal: false, vertical: true)
      .multilineTextAlignment(centered ? .center : .leading)
    }
  }

  private var mixArtists: String? {
    guard case .mix(let mix, _, _) = item, !mix.description.isEmpty else { return nil }
    return mix.description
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
  @State private var loadedRevision: Int?
  @State private var failed = false
  @State private var attempt = 0

  var body: some View {
    Group {
      if let value {
        GeometryReader { content(value, $0.size.width) }
          .environment(\.jamArtworkPage, true)
          .safeAreaInset(edge: .bottom, spacing: 0) {
            if failed {
              Button("Couldn’t Refresh · Try Again") { attempt += 1 }.padding()
                .buttonStyle(.glass)
            }
          }
      } else {
        Group {
          if failed {
            RemoteEmpty(title: "Can’t Load Music", symbol: "music.note.list",
                        message: "This collection may have changed.") {
              Button("Try Again") { attempt += 1 }
            }
          } else if let item = preview?.summary(at: client.libraryRevision) {
            GeometryReader { JamCollectionPreview(item: item, bounds: $0.size) }
              .environment(\.jamArtworkPage, true)
              .background { JamBackdrop(artwork: item.previewArtwork) }
          } else {
            JamSkeletonRows().padding(.top, 180)
          }
        }
        .jamPageChrome {}
      }
    }
    .task(id: [client.libraryRevision, attempt]) {
      let revision = client.libraryRevision
      guard loadedRevision != revision || failed else { return }
      failed = false
      do {
        if value != nil { try await client.waitForLibraryEdits(revision) }
        let next = try await load(client.api)
        try Task.checkCancellation()
        value = next
        loadedRevision = revision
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
  enum Origin {
    case saved(String)
    case similar(JamSimilarSeed)
  }
  let origin: Origin
  var preview: JamBrowsePreview?
  private var source = JamListSource()
  @EnvironmentObject private var client: JamClient

  var body: some View {
    JamLibraryDetail(load: load, preview: preview) { detail, width in
      let mix = detail.summary
      let context: PlaybackContext = switch origin {
      case .saved: .mix(mix)
      case .similar(let seed): seed.context
      }
      let selection = JamSelection(tracks: detail.tracks, context: context)
      JamNativeList(content: songs(selection), slots: [
        "header": AnyView(JamListHeader(item: .mix(mix, playedAt: nil, pinned: false), width: width,
                                        info: saved ? "Mix" : "Mix · Updated today")),
        "footer": AnyView(JamListFooter(count: detail.tracks.count, durationMs: mix.durationMs))
      ])
      .background { JamBackdrop(artwork: mix.artworks.first ?? .jamEmptyBackdrop) }
      .jamPageChrome {
        if saved && !mix.custom { JamHeart(item: .mix(mix), size: 19) }
        JamPageMenu(label: "Mix Options") {
          JamPlayActions(selection: selection)
          if client.canEditLibrary, (1...1_000).contains(detail.tracks.count) {
            Button {
              client.playlistPicker = JamPlaylistPicker(tracks: detail.tracks, newName: mix.name)
            } label: { Label("Save as Playlist", systemImage: "text.badge.plus") }
          }
        }
      }
    }
  }

  private var saved: Bool {
    if case .saved = origin { return true }
    return false
  }

  private func load(_ api: JamAPI) async throws -> MixDetail {
    switch origin {
    case .saved(let id): try await api.mix(id)
    case .similar(let seed): try await client.similarMix(seed)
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
    .toolbar(editing ? .hidden : .automatic, for: .tabBar)
    .preference(key: JamHideAccessory.self, value: editing)
    .onChange(of: editable) { if !editable { draft = nil } }
    .onChange(of: original.map(\.itemId)) {
      guard editing, !writing else { return }
      draft = nil
      client.notice = "The playlist changed. Try reordering it again."
    }
    .jamPageChrome(cancel: editing ? { draft = nil } : nil, disabled: writing) {
      if editing {
        Button("Done", systemImage: "checkmark", action: save)
          .labelStyle(.iconOnly).buttonStyle(.glassProminent).buttonBorderShape(.circle)
          .controlSize(.large).tint(.jamAccent).disabled(writing)
      } else {
        JamPageMenu(label: "Playlist Options") {
          JamPlayActions(selection: selection)
          if editable && rows.count > 1 {
            Button { draft = JamPlaylistDraft(rows) } label: { Label("Reorder Songs", systemImage: "arrow.up.arrow.down") }
          }
        }
        .disabled(writing)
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
