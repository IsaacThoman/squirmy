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
        if footer.cursor != nil || songs.contains(where: \.playableInJam) {
          JamPageMenu(label: "More options for Liked Songs") {
            JamPlayActions(selection: selection, remaining: footer.cursor.map { JamSongPages(cursor: $0, list: .liked) })
          }
        }
      }
    }
  }

  private func songList(_ selection: JamSelection, width: CGFloat, footer: JamPageFooter) -> some View {
    var content = JamListContent()
    content.addSongs(selection, source: source, slot: "header",
                     remaining: footer.cursor.map { JamSongPages(cursor: $0, list: .liked) })
    content.addSection("footer", slot: "footer")
    let message = client.canEditLibrary ? "Tap a heart to save a song to \(client.hostLibrary)." : ""
    return JamNativeList(content: content, slots: [
      "header": AnyView(JamListHeader(item: .liked(playedAt: nil, pinned: false), width: width)),
      "footer": footer.complete
        ? AnyView(JamListFooter(count: selection.tracks.count, durationMs: selection.tracks.reduce(0) { $0 + $1.durationMs },
                                empty: "No Liked Songs Yet", message: message))
        : (selection.tracks.isEmpty && footer.loading ? AnyView(JamSkeletonRows()) : AnyView(footer))
    ], endRows: 25, onEnd: footer.loadMore)
  }
}

/// Keep the same artwork-first, inline layout as the album page.
struct JamListHeader: View {
  let item: LibraryItem
  let width: CGFloat
  var byline: String?
  var info: String?
  var songsGap: CGFloat = 18
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var fontScale: CGFloat = 1
  private var ink = CatalogInk()

  var body: some View {
    let centered = type.isAccessibilitySize
    let layout = JamCollectionLayout(width: width, centered: centered)
    let scale = min(1.3, fontScale)
    let secondaryScale = min(1.6, fontScale)
    let artists = byline ?? mixArtists
    let art = JamLibraryArt(item: item, size: layout.side)
      .shadow(color: .black.opacity(0.28), radius: 14, y: 6)
    layout.header(item.jamTitle, artist: artists, scale: scale, songsGap: songsGap) {
      if case .playlist(let playlist, _, _) = item, let first = playlist.artworks.first {
        CoverButton(artwork: first, title: playlist.name, artworks: playlist.artworks) { art }
      } else {
        art.background(JamArtworkSource())
      }
      VStack(alignment: centered ? .center : .leading, spacing: 0) {
        layout.heading(item.jamTitle, scale: scale).foregroundStyle(ink.text)
        if let artists {
          layout.byline(scale: secondaryScale) { Text(artists) }.foregroundStyle(ink.text)
        }
        layout.facts(info ?? (mixArtists == nil ? item.jamByline : "Mix"), scale: secondaryScale)
          .foregroundStyle(ink.muted)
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
  @ViewBuilder let content: (Value, CGFloat, Int) -> Content
  @EnvironmentObject private var client: JamClient
  @Environment(\.dismiss) private var dismiss
  @State private var value: Value?
  @State private var loadedRevision: Int?
  @State private var failed = false
  @State private var attempt = 0

  var body: some View {
    Group {
      if let value, let loadedRevision {
        GeometryReader { content(value, $0.size.width, loadedRevision) }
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
    JamLibraryDetail(load: load, preview: preview) { detail, width, _ in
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
        let canSave = client.canEditLibrary && (1...1_000).contains(detail.tracks.count)
        if canSave || selection.tracks.contains(where: \.playableInJam) {
          JamPageMenu(label: "More options for \(mix.name)") {
            JamPlayActions(selection: selection)
            if canSave {
              Section {
                Button {
                  client.playlistPicker = JamPlaylistPicker(tracks: detail.tracks, newName: mix.name)
                } label: { Label("Save as Playlist", systemImage: "text.badge.plus") }
              }
            }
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
    JamLibraryDetail(load: { try await $0.playlist(id) }, preview: preview) { playlist, width, revision in
      JamPlaylistRows(playlist: playlist, width: width, revision: revision)
    }
  }
}

private struct JamPlaylistRows: View {
  let playlist: JamPlaylist
  let width: CGFloat
  let revision: Int
  @EnvironmentObject private var client: JamClient
  @Environment(\.colorScheme) private var scheme
  private var source = JamListSource()
  @StateObject private var edits = JamPlaylistEdits()
  @State private var removal: Removal?
  @State private var failure: (id: UUID, message: String)?

  private func fail(_ message: String) {
    failure = (UUID(), message)
    UIAccessibility.post(notification: .announcement, argument: message)
  }

  private struct Removal {
    let id = UUID()
    let rows: [PlaylistItem]
    let summary: PlaylistSummary
    var savedAt: Int?
  }

  private var editable: Bool { playlist.editable && client.canEditLibrary }
  private var editing: Bool { editable && edits.editing }
  private var removing: Bool { removal != nil && removal?.savedAt == nil }
  private var applied: Removal? {
    guard editable, let removal, removal.savedAt.map({ revision < $0 }) ?? true else { return nil }
    return removal
  }

  private var host: JamPlaylistEdits.Host {
    let id = playlist.id
    let client = client
    return JamPlaylistEdits.Host(allowed: { client.canEditLibrary }, write: { move in
      failure = nil
      let saved: Void? = await client.editLibrary(onFailure: { error in
        let conflict = move.expectedSource != nil && (error as? JamFailure)?.playlistChanged == true
        fail(conflict ? "The playlist changed before the move could be undone." : "Couldn’t move the song. Try again.")
      }) { try await $0.move(move, in: id) }
      return saved == nil ? nil : client.libraryRevision
    }, read: {
      do {
        let current = try await client.api.playlist(id)
        guard current.editable, client.canEditLibrary else { return nil }
        return current.items
      } catch {
        if !Task.isCancelled { fail("Couldn’t check the playlist. Your moves may still be saved.") }
        return nil
      }
    }, stale: { fail("The playlist changed. Try the move again.") })
  }

  private func header(_ summary: PlaylistSummary) -> some View {
    VStack(spacing: 0) {
      JamListHeader(item: .playlist(summary, playedAt: nil, pinned: false), width: width,
                    songsGap: failure == nil ? 18 : 14)
      if let failure {
        HStack(spacing: 5) {
          Image(systemName: "exclamationmark.circle").accessibilityHidden(true)
          Text(failure.message).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(Color(scheme == .dark ? RGB(255, 143, 135) : RGB(196, 43, 43)))
        .padding(.horizontal, 22).padding(.bottom, 15)
      }
    }
  }

  var body: some View {
    let draft = editable ? edits.draft : nil
    let rows = draft?.rows ?? applied?.rows ?? playlist.items ?? []
    let base = applied?.summary ?? playlist.summary
    let summary = draft?.preview(base) ?? base
    let selection = JamSelection(tracks: rows.map(\.track), context: .playlist(summary))
    JamNativeList(content: songs(rows, selection: selection), slots: [
      "header": AnyView(header(summary)),
      "footer": AnyView(JamListFooter(count: rows.count, durationMs: summary.durationMs,
                                     message: editable ? "Choose Add to Playlist from a song’s menu to put it here." : ""))
    ], editing: editing, onMove: { move in
      guard editing, move.fromSection == "songs", move.section == "songs",
            (move.to == 0) == (move.after == nil), edits.drop(move.item, after: move.after, host: host) else {
        host.stale()
        return
      }
    })
    .transformEnvironment(\.jamContentBottom) { if editing { $0 = 0 } }
    .background { JamBackdrop(artwork: summary.artworks.first ?? .jamEmptyBackdrop) }
    .toolbar(editing ? .hidden : .automatic, for: .tabBar)
    .preference(key: JamHideAccessory.self, value: editing)
    .task(id: failure?.id) {
      guard let failure else { return }
      // Match the signed-in app's inlineFeedback lifetime, including repeated failures.
      do { try await Task.sleep(for: .seconds(8)) } catch { return }
      if self.failure?.id == failure.id { self.failure = nil }
    }
    .onChange(of: editable) { if !editable { edits.stop(); removal = nil } }
    .onChange(of: revision) {
      if !removing && applied == nil { removal = nil }
      if editable { edits.refresh(playlist.items ?? [], revision: revision) }
    }
    .jamPageChrome(cancel: editing ? cancel : nil) {
      if editing {
        Button {
          UISelectionFeedbackGenerator().selectionChanged()
          edits.done()
        } label: {
          Image(systemName: "checkmark").font(.system(size: 18)).foregroundStyle(.white)
            .frame(width: 30, height: 30).contentShape(Rectangle())
        }
        .buttonStyle(.glassProminent).buttonBorderShape(.circle)
        .frame(width: 44, height: 44)
        .tint(scheme == .dark ? Color(RGB(106, 80, 196)) : .jamAccent)
        .accessibilityLabel("Done")
      } else if rows.contains(where: { $0.track.playableInJam }) || (editable && rows.count > 1) {
        JamPageMenu(label: "More options for \(summary.name)") {
          JamPlayActions(selection: selection)
          if editable && rows.count > 1 {
            Section {
              Button {
                guard editable, !removing else { return }
                UISelectionFeedbackGenerator().selectionChanged()
                edits.begin(rows, revision: revision)
              } label: { Label("Reorder Songs", systemImage: "arrow.up.arrow.down") }
              .disabled(removing)
            }
          }
        }
      }
    }
  }

  private func songs(_ rows: [PlaylistItem], selection: JamSelection) -> JamListContent {
    var content = JamListContent()
    let canRemove = editable && !editing && !removing && edits.worker == nil
    content.addSongs(selection, source: source, slot: "header", ids: rows.map(\.itemId), reorder: editing,
                     remove: canRemove ? { index in remove(rows[index]) } : nil)
    content.addSection("footer", slot: "footer")
    return content
  }

  private func cancel() {
    UISelectionFeedbackGenerator().selectionChanged()
    edits.cancel(host: host)
  }

  private func remove(_ item: PlaylistItem) {
    guard editable && !editing && !removing && edits.worker == nil else { return }
    var rows = edits.draft?.rows ?? applied?.rows ?? playlist.items ?? []
    guard let index = rows.firstIndex(where: { $0.itemId == item.itemId }) else { return }
    var summary = applied?.summary ?? playlist.summary
    summary.durationMs = max(0, summary.durationMs - rows.remove(at: index).track.durationMs)
    summary.trackCount = rows.count
    edits.stop()
    let edit = Removal(rows: rows, summary: summary)
    removal = edit
    Task {
      failure = nil
      let saved: Void? = await client.editLibrary(onFailure: { _ in
        fail("Couldn’t remove the song. Try again.")
      }) { try await $0.remove(item.itemId, from: playlist.id) }
      guard removal?.id == edit.id else { return }
      if saved != nil { removal?.savedAt = client.libraryRevision }
      else { removal = nil }
    }
  }
}
