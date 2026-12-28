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
        layout.heading(item.jamTitle, scale: scale).foregroundStyle(ink.text).lineLimit(4)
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
  @State private var failure: JamFailure?
  @State private var attempt = 0

  private var unplayable: Bool {
    failure?.code == "nothing_playable" || failure?.code == "not_playable"
  }

  private var failureTitle: String {
    unplayable ? "Not Available" : "Can’t Load Music"
  }

  private var failureMessage: String {
    if unplayable {
      return failure?.errorDescription ?? "These songs aren’t available to play."
    }
    if failure?.code == "rate_limited" {
      return failure?.errorDescription ?? "Too many requests. Try again in a moment."
    }
    return "This collection may have changed."
  }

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
            RemoteEmpty(title: failureTitle, symbol: "music.note.list",
                        message: failureMessage) {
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
      failure = nil
      do {
        if value != nil { try await client.waitForLibraryEdits(revision) }
        let next = try await load(client.api)
        try Task.checkCancellation()
        value = next
        loadedRevision = revision
      } catch let error as JamFailure where error.code == "mix_not_found" || error.code == "playlist_not_found" {
        // Someone removed the collection while this page was open. Its songs
        // are no longer part of the shared Library and a retry won't help.
        if !Task.isCancelled { dismiss() }
      } catch let error as JamFailure where error.code == "nothing_playable" || error.code == "not_playable" {
        if !Task.isCancelled {
          value = nil
          loadedRevision = nil
          failure = error
          failed = true
        }
      } catch {
        if !Task.isCancelled {
          failure = error as? JamFailure
          failed = true
        }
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
        let playable = selection.tracks.contains(where: \.playableInJam)
        let canSave = client.canEditLibrary && playable && (1...1_000).contains(detail.tracks.count)
        if playable {
          JamPageMenu(label: "More options for \(mix.coverName)") {
            JamPlayActions(selection: selection)
            if canSave {
              Section {
                Button {
                  client.playlistPicker = JamPlaylistPicker(tracks: detail.tracks, newName: mix.coverName)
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
  @State private var removals = JamPlaylistRemovals()
  @State private var resyncRequest = 0
  @State private var failure: (id: UUID, message: String)?

  private func fail(_ message: String) {
    resyncRequest += 1
    failure = (UUID(), message)
    UIAccessibility.post(notification: .announcement, argument: message)
  }

  private var editable: Bool { playlist.editable && client.canEditLibrary }
  private var editing: Bool { editable && edits.editing }
  private var removing: Bool { removals.isRemoving }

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
        .foregroundStyle(Color.jamDanger)
        .padding(.horizontal, 22).padding(.bottom, 15)
      }
    }
  }

  var body: some View {
    let draft = editable ? edits.draft : nil
    let serverItems = playlist.items ?? []
    let visibleServerItems = editable ? removals.filter(serverItems) : serverItems
    let rows = draft?.rows ?? visibleServerItems
    let base = editable ? removals.summary(from: playlist.summary, items: serverItems) : playlist.summary
    let summary = draft?.preview(base) ?? base
    let selection = JamSelection(tracks: rows.map(\.track), context: .playlist(summary))
    JamNativeList(content: songs(rows, selection: selection), slots: [
      "header": AnyView(header(summary)),
      "footer": AnyView(JamListFooter(count: rows.count, durationMs: summary.durationMs,
                                     message: editable ? "Choose Add to Playlist from a song’s menu to put it here." : ""))
    ], editing: editing, resyncRequest: resyncRequest, onMove: { move in
      guard editing, move.fromSection == "songs", move.section == "songs",
            (move.to == 0) == (move.after == nil), edits.drop(move.item, after: move.after, host: host) else {
        resyncRequest += 1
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
    .onChange(of: editable) { if !editable { edits.stop(); removals.reset() } }
    .onChange(of: revision) {
      let current = playlist.items ?? []
      removals.reconcile(with: current)
      if editable { edits.refresh(removals.filter(current), revision: revision) }
    }
    .onChange(of: playlist.items?.map(\.itemId)) {
      let current = playlist.items ?? []
      removals.reconcile(with: current)
      if editable { edits.refresh(removals.filter(current), revision: revision) }
    }
    .onChange(of: removals.isRemoving) {
      if !removals.isRemoving { removals.reconcile(with: playlist.items ?? []) }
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
    let current = edits.draft?.rows ?? removals.filter(playlist.items ?? [])
    guard current.contains(where: { $0.itemId == item.itemId }) else { return }
    edits.stop()
    let token = removals.start(item.itemId)
    let id = playlist.id
    Task {
      failure = nil
      let saved: Void? = await client.editLibrary(onFailure: { _ in
        fail("Couldn’t remove the song. Try again.")
      }) { try await $0.remove(item.itemId, from: id) }
      removals.finish(token, succeeded: saved != nil, currentItems: playlist.items ?? [])
    }
  }
}
