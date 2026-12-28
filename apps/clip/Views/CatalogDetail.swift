import SafariServices
import SwiftUI

/// Reuse the finished page's header while its details load. No menu, heart
/// or playback action is available until the host answers for this page.
struct JamCollectionPreview: View {
  let item: LibraryItem
  let bounds: CGSize
  @Environment(\.jamPageLayout) private var layout

  var body: some View {
    VStack(spacing: 0) {
      Group {
        switch item {
        case .album(let album, _, _): AlbumHeader(album: album, width: bounds.width)
        case .artist(let artist, _, _): ArtistHeader(artist: artist, bounds: bounds)
        case .playlist, .mix, .liked: JamListHeader(item: item, width: bounds.width)
        }
      }
      .allowsHitTesting(false)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(item.jamTitle)
      .accessibilityAddTraits(.isHeader)
      switch item {
      case .album: JamSkeletonRows(count: item.previewSkeletonRows, numbered: true)
      case .artist: JamSkeletonRows(count: item.previewSkeletonRows).padding(.top, 76)
      case .playlist, .mix, .liked: JamSkeletonRows(count: item.previewSkeletonRows)
      }
    }
    .padding(.top, layout?.header ?? 0)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .clipped()
  }
}

private struct DetailRefresh {
  let checking: Bool
  let overdue: Bool
  let failed: Bool
  let revision: Int?
  let retry: () -> Void
}

private struct JamDetail<Item: Decodable & Sendable, Content: View>: View {
  let load: @MainActor (JamClient, Int) async throws -> Item
  let pending: (Item) -> Bool
  var preview: JamBrowsePreview?
  var banner = false
  var canSeedSimilar: ((Item) -> Bool)?
  let collection: (Item) -> CatalogCollection
  let selection: (Item) -> JamSelection
  @ViewBuilder let content: (Item, CGSize, JamSelection, DetailRefresh) -> Content
  @EnvironmentObject private var client: JamClient
  @State private var value: Item?
  @State private var edge: Color?
  @State private var loadedRevision: Int?
  @State private var failed = false
  @State private var overdue = false
  @State private var retry = 0

  var body: some View {
    let item = value.map(collection)
    let summary = value == nil && !failed ? preview?.summary(at: client.libraryRevision) : nil
    GeometryReader { bounds in
      if let value {
        let songs = selection(value)
        let refresh = DetailRefresh(checking: loadedRevision == nil && !failed, overdue: overdue, failed: failed,
                                    revision: loadedRevision, retry: checkAgain)
        content(value, bounds.size, songs, refresh)
          .safeAreaInset(edge: .bottom, spacing: 0) {
            if (failed || overdue) && (banner || !songs.tracks.isEmpty) {
              Button("Try Again", action: checkAgain).padding()
            }
          }
      } else if let summary {
        JamCollectionPreview(item: summary, bounds: bounds.size)
      } else {
        Color.clear
      }
    }
    .environment(\.jamArtworkPage, true)
    .environment(\.jamBackdropEdge, edge)
    .background { JamBackdrop(artwork: item?.artwork ?? summary?.previewArtwork) { edge = $0 } }
    .jamPageChrome(banner: banner && (item?.artwork ?? summary?.previewArtwork) != nil) {
      if let value, let item {
        JamHeart(item: item.item, size: 19)
        let songs = selection(value)
        let seedSimilar = canSeedSimilar?(value) ?? songs.tracks.contains(where: \.canSeedSimilar)
        if item.hasMenu(songs, canEdit: client.canEditLibrary, canSuggest: client.canSuggest && seedSimilar) {
          JamPageMenu(label: "More options for \(item.title)") {
            CollectionActions(collection: item, selection: songs, canSeedSimilar: seedSimilar)
          }
        }
      }
    }
    .overlay {
      if value == nil && summary == nil {
        if failed {
          RemoteEmpty(title: "Can’t Load Music", symbol: "music.note", message: "Try again in a moment.") {
            Button("Try Again", action: checkAgain)
          }
        } else { JamSkeletonRows(numbered: !banner).padding(.top, 180)
            .frame(maxHeight: .infinity, alignment: .top).allowsHitTesting(false) }
      }
    }
    .task(id: [retry, client.libraryRevision]) {
      let revision = client.libraryRevision
      if let value, loadedRevision == revision, !pending(value) { return }
      failed = false
      overdue = false
      do {
        if let loadedRevision, loadedRevision != revision { try await client.waitForLibraryEdits(revision) }
        let first = try await load(client, 0)
        try Task.checkCancellation()
        value = first
        loadedRevision = revision
        guard pending(first) else { return }
        let wait = JamDetailWait(artist: banner)
        while !Task.isCancelled {
          let asked = ContinuousClock.now
          let milliseconds = wait.milliseconds(at: asked)
          guard milliseconds > 0 else { overdue = true; return }
          do {
            let next = try await load(client, milliseconds)
            try Task.checkCancellation()
            value = next
            guard pending(next) else { return }
          } catch {
            try Task.checkCancellation()
            if let failure = error as? JamFailure, failure.terminal { throw failure }
            try await Task.sleep(until: wait.next(after: .now, failed: true), clock: .continuous)
            continue
          }
          try await Task.sleep(until: wait.next(after: asked, failed: false), clock: .continuous)
        }
      } catch { if !Task.isCancelled && !(error is CancellationError) { failed = true } }
    }
  }

  private func checkAgain() {
    UISelectionFeedbackGenerator().selectionChanged()
    loadedRevision = nil
    retry += 1
  }
}

struct JamAlbum: View {
  let id: String
  @EnvironmentObject private var client: JamClient
  @State private var similar: MixDetail?
  var preview: JamBrowsePreview?
  @Environment(\.openJamPage) private var open
  private var source = JamListSource()

  var body: some View {
    JamDetail(load: { try await $0.album(id, wait: $1 > 0, maximum: $1) },
              pending: { $0.detailPending == true && $0.discs.allSatisfy { $0.tracks.isEmpty } }, preview: preview,
              collection: { .album($0.summary) },
              selection: { JamSelection(tracks: $0.tracks, context: .album($0.summary)) }) { album, bounds, selection, refresh in
      albumList(album, width: bounds.width, selection: selection, refresh: refresh)
        .task(id: client.canSuggest && !selection.tracks.isEmpty ? client.libraryRevision : nil) {
          guard client.canSuggest, selection.tracks.contains(where: \.canSeedSimilar) else { similar = nil; return }
          // Recommendations never hold up the album's own rows or playback.
          if let detail = try? await client.similarMix(.album(album.id)), !Task.isCancelled { similar = detail }
        }
    }
  }

  private func albumList(_ album: AlbumDetail, width: CGFloat, selection: JamSelection, refresh: DetailRefresh) -> some View {
    var list = JamListContent()
    var slots = [String: AnyView]()
    list.addSection("header", slot: "header")
    slots["header"] = AnyView(AlbumHeader(album: album.summary, width: width, detail: album))
    // The page's context includes every disc. A row needs its absolute position even
    // when the same recording appears several times or earlier tracks can't play.
    let discs = album.discs.filter { !$0.tracks.isEmpty }
    if discs.isEmpty {
      list.addSection("status", slot: "status")
      slots["status"] = AnyView(albumStatus(album, refresh: refresh))
    }
    var offset = 0
    for (i, disc) in discs.enumerated() {
      let key = "disc:\(i)"
      if discs.count > 1 {
        let title = ["Disc \(disc.disc)", disc.title].compactMap { $0 }.joined(separator: " · ")
        list.addSection("heading:\(key)", slot: key)
        slots[key] = AnyView(Text(title).font(.headline).accessibilityAddTraits(.isHeader)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 22).padding(.top, i == 0 ? 0 : 20).padding(.bottom, 8))
      }
      let numbers = disc.tracks.enumerated().map { index, song in song.position ?? index + 1 }
      list.addSongs(selection, source: source, section: key,
                    indices: Array(offset..<(offset + disc.tracks.count)), numbers: numbers, albumCredit: album.artistCredit)
      offset += disc.tracks.count
    }
    list.addSection("footer", slot: "footer")
    slots["footer"] = AnyView(VStack(alignment: .leading, spacing: 18) {
      AlbumFooter(album: album)
      if let text = album.description, !text.isEmpty {
        ReadMore(text: text, lines: 6)
      }
    }.frame(maxWidth: .infinity, alignment: .leading))
    let versions = album.versions.filter { $0.id != album.id }
    if !versions.isEmpty {
      list.addTitle("Other Versions", section: "versionsTitle", top: 28)
      list.addTiles(versions.map(CatalogCollection.album), source: source, width: width, section: "versions", rail: true)
    }
    if let more = album.moreBy, !more.albums.isEmpty {
      list.addTitle("More by \(more.artist.name)", section: "moreTitle", top: 28, seeAll: {
        UISelectionFeedbackGenerator().selectionChanged()
        open(.artist(more.artist.id))
      })
      list.addTiles(more.albums.map(CatalogCollection.album), source: source, width: width, section: "more", rail: true)
    }
    if let similar, similar.tracks.contains(where: { $0.album?.id != album.id }) {
      list.addSection("similar", slot: "similar")
      slots["similar"] = AnyView(JamSimilarSongs(mix: similar, albumID: album.id, width: width) {
        open(.similar(.album(album.id)))
      })
    }
    return JamNativeList(content: list, slots: slots)
  }

  @ViewBuilder private func albumStatus(_ album: AlbumDetail, refresh: DetailRefresh) -> some View {
    if album.detailPending == true && !refresh.overdue && !refresh.failed {
      HStack(spacing: 10) {
        ProgressView()
        Text("Looking up the songs…").font(.subheadline).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity).padding(.vertical, 28)
      .accessibilityElement(children: .ignore).accessibilityLabel("Looking up the songs")
    } else {
      let title = refresh.failed ? "Couldn’t Load Songs" : refresh.overdue ? "Still Looking for the Songs" : "No Songs Listed"
      let message = refresh.failed ? "Try again in a moment." : refresh.overdue
        ? "This is taking longer than usual. They will show up here when they arrive."
        : "The server doesn’t know this album’s songs yet."
      RemoteEmpty(title: title, symbol: "music.note", message: message) {
        Button(action: refresh.retry) {
          if refresh.checking { ProgressView() } else { Text("Check Again") }
        }
        .buttonStyle(.glassProminent).controlSize(.large).tint(.jamAccent)
        .disabled(refresh.checking).accessibilityLabel("Check Again")
      }
    }
  }
}

extension JamCollectionLayout {
  func header<Content: View>(_ title: String, artist: String?, explicit: Bool = false, scale: CGFloat, songsGap: CGFloat = 18,
                             @ViewBuilder content: () -> Content) -> some View {
    let beside = fitsBeside(title, artist: artist, explicit: explicit, fontScale: scale)
    let layout = beside ? AnyLayout(HStackLayout(spacing: gap))
      : AnyLayout(VStackLayout(alignment: centered ? .center : .leading, spacing: centered ? 21 : 16))
    return layout { content() }
      .frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
      .padding(.horizontal, 22).padding(.top, coverTop).padding(.bottom, songsGap)
  }

  func heading(_ title: String, explicit: Bool = false, scale: CGFloat) -> some View {
    CatalogTitle(title: title, explicit: explicit, size: titleSize * scale)
      .tracking(centered ? 0.2 : wide ? -0.6 : -0.4)
      .frame(minHeight: titleLine * scale)
      .accessibilityAddTraits(.isHeader)
  }

  func byline<Content: View>(scale: CGFloat, @ViewBuilder content: () -> Content) -> some View {
    content()
      .font(.system(size: artistSize * scale))
      .lineLimit(2)
      .frame(minHeight: artistLine * scale)
      .padding(.top, wide || centered ? 4 : 3)
  }

  func facts(_ text: String, scale: CGFloat) -> some View {
    Text(text)
      .font(.system(size: (wide ? 15 : 13) * scale, weight: .semibold))
      .tracking(wide ? -0.2 : -0.08)
      .lineLimit(2)
      .frame(minHeight: (wide ? 20 : 18) * scale)
      .padding(.top, factsGap)
  }
}

private struct AlbumHeader: View {
  let album: AlbumSummary
  let width: CGFloat
  var detail: AlbumDetail?
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .body) private var fontScale: CGFloat = 1
  @State private var chooser = AlbumArtistChooser.Anchor()
  private var scale: CGFloat { min(1.3, fontScale) }
  private var secondaryScale: CGFloat { min(1.6, fontScale) }
  private var ink = CatalogInk()

  private var centered: Bool { size.isAccessibilitySize }
  private var layout: JamCollectionLayout { JamCollectionLayout(width: width, centered: centered) }
  private var wide: Bool { layout.wide }
  private var side: CGFloat { layout.side }
  private var artistHeight: CGFloat { layout.artistLine * secondaryScale }
  private var explicit: Bool { detail?.tracks.contains { $0.explicit == true } == true }
  private var facts: (text: String, spoken: String) {
    let info = [album.type == .album ? nil : albumTypeLabel(album.type), detail?.genres.first, album.year.map(String.init)]
      .compactMap { $0 }.joined(separator: " · ")
    let format = detail?.formatLabel ?? ""
    let spoken = detail?.formatAccessibilityLabel ?? format
    return ([info, format].filter { !$0.isEmpty }.joined(separator: " · "),
            [info, spoken].filter { !$0.isEmpty }.joined(separator: ", "))
  }

  var body: some View {
    layout.header(album.title, artist: album.artistCredit, explicit: explicit, scale: scale, songsGap: 22) {
      cover
      metadata
    }
  }

  private var cover: some View {
    CoverButton(artwork: album.artwork, title: album.title, credit: album.artistCredit, radius: wide || centered ? 12 : 9) {
      JamCover(artwork: album.artwork, size: wide ? 1200 : 600, radius: wide || centered ? 12 : 9)
        .frame(width: side, height: side)
        .shadow(color: .black.opacity(centered ? 0.42 : (wide ? 0.34 : 0.28)),
                radius: centered ? 22 : (wide ? 20 : 14), y: centered ? 12 : (wide ? 10 : 6))
    }
  }

  private var metadata: some View {
    VStack(alignment: centered ? .center : .leading, spacing: 0) {
      layout.heading(album.title, explicit: explicit, scale: scale)
      if !album.artistCredit.isEmpty {
        layout.byline(scale: secondaryScale) {
          if let first = album.artists.first {
            Button {
              if album.artists.count == 1 { openArtist(first) }
              else { chooser.show(album.artists, select: openArtist) }
            } label: { artistLabel }
            .accessibilityLabel(album.artistCredit)
            .accessibilityHint(album.artists.count > 1 ? "Chooses an artist to open" : "Opens the artist")
            .accessibilityAddTraits(.isLink)
            .accessibilityRemoveTraits(.isButton)
            .background {
              if album.artists.count > 1 { AlbumArtistChooser(anchor: chooser).allowsHitTesting(false) }
            }
          } else { Text(album.artistCredit) }
        }
        .buttonStyle(ArtistPress())
      }
      let facts = facts
      if !facts.text.isEmpty {
        layout.facts(facts.text, scale: secondaryScale).foregroundStyle(ink.muted)
          .accessibilityLabel(facts.spoken)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .foregroundStyle(ink.text)
    .multilineTextAlignment(centered ? .center : .leading)
  }

  private func openArtist(_ artist: ArtistRef) {
    UISelectionFeedbackGenerator().selectionChanged()
    open(.artist(artist.id))
  }

  private struct ArtistPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
      configuration.label.opacity(configuration.isPressed ? 0.6 : 1)
    }
  }

  private var artistLabel: some View {
    // Keep the chevron with the last word on wrapped credits. Match the
    // signed-in page's 44 point hit area without pushing the facts down.
    let arrow = Text(Image(systemName: "chevron.right"))
      .font(.system(size: 12 * secondaryScale, weight: .semibold)).foregroundColor(ink.muted)
      .baselineOffset(1.5 * secondaryScale)
    let slop = max(8, ceil((44 - artistHeight) / 2))
    let label = Text("\(album.artistCredit)\u{2009}\(arrow)")
    // A wrapped credit occupies the whole text column, even if SwiftUI
    // balances the words into two shorter lines.
    return ViewThatFits(in: .horizontal) {
      label.fixedSize(horizontal: true, vertical: false)
      label.frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
    }
    .padding(.vertical, slop).padding(.horizontal, 8).contentShape(Rectangle())
    .padding(.vertical, -slop).padding(.horizontal, -8)
  }
}

/// Match ActionSheetIOS without an explicit anchor. On the phone an anchored
/// confirmation dialog leaves the page interactive and hides Cancel.
private struct AlbumArtistChooser: UIViewControllerRepresentable {
  @MainActor final class Anchor {
    weak var controller: UIViewController?

    func show(_ artists: [ArtistRef], select: @escaping (ArtistRef) -> Void) {
      guard let controller, let window = controller.viewIfLoaded?.window,
            controller.presentedViewController == nil else { return }
      let sheet = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
      for artist in artists {
        sheet.addAction(UIAlertAction(title: artist.name, style: .default) { _ in select(artist) })
      }
      sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
      sheet.modalPresentationStyle = .popover
      if let popover = sheet.popoverPresentationController {
        popover.permittedArrowDirections = []
        if controller.traitCollection.userInterfaceIdiom == .pad {
          popover.sourceView = window
          popover.sourceRect = window.bounds
        }
      }
      controller.present(sheet, animated: true)
    }
  }

  let anchor: Anchor
  func makeUIViewController(context: Context) -> UIViewController {
    let controller = UIViewController()
    controller.view.backgroundColor = .clear
    return controller
  }

  func updateUIViewController(_ controller: UIViewController, context: Context) {
    anchor.controller = controller
  }
}

func jamSongTotal(_ count: Int, _ durationMs: Int) -> String {
  let songs = plural(count, "song")
  guard durationMs > 0 else { return songs }
  let minutes = max(1, Int((Double(durationMs) / 60_000).rounded()))
  let time = [minutes >= 60 ? plural(minutes / 60, "hour") : nil, minutes % 60 > 0 ? plural(minutes % 60, "minute") : nil]
  return songs + ", " + time.compactMap { $0 }.joined(separator: " ")
}

private struct AlbumFooter: View {
  let album: AlbumDetail
  private var ink = CatalogInk()

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      if let date = album.releaseDate.flatMap(formatReleaseDate) { Text(date) }
      if album.trackCount > 0 { Text(jamSongTotal(album.trackCount, album.durationMs)) }
      if let label = album.label, !label.isEmpty {
        let year = album.year ?? album.releaseDate.flatMap { Int($0.prefix(4)) }
        Text(["℗", year.map(String.init), label].compactMap { $0 }.joined(separator: " "))
      }
    }
    .font(.footnote).foregroundStyle(ink.quiet)
    .padding(.horizontal, 22).padding(.top, 18)
  }
}

private extension ArtistSongKind {
  func byline(host: String?) -> String {
    switch self {
    case .top: "Updates with the artist’s top songs"
    case .played: "Played in this listening session"
    case .liked: host.map { "Updates with \($0)’s liked songs" } ?? "Updates with the host’s liked songs"
    }
  }

  var emptySymbol: String {
    switch self {
    case .top: "music.note"
    case .played: "clock.arrow.circlepath"
    case .liked: "heart"
    }
  }

  /// Distinguish Top Songs, Most Listened and Liked Songs so "Continue from here"
  /// separates them while staying inside the server's guest context contract.
  func playbackContext(for artist: ArtistSummary) -> PlaybackContext {
    switch self {
    case .top: .artist(artist)
    case .played: PlaybackContext(type: .artist, id: nil, title: "\(artist.name) · \(rawValue)")
    case .liked: PlaybackContext(type: .liked, id: nil, title: "\(artist.name) · \(rawValue)")
    }
  }
}

private extension JamClient {
  func playedByArtist(_ artist: String, in room: [JamTrackKey]) async throws -> [TrackSummary] {
    let songs = try await sharedSongs(room)
    try Task.checkCancellation()
    return songs.filter { song in song.artists.contains { $0.id == artist } }
  }
}

private struct ArtistSongTitle: View {
  @Binding var kind: ArtistSongKind
  let supportsLikes: Bool
  let seeAll: (() -> Void)?
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  private var ink = CatalogInk()

  var body: some View {
    HStack(spacing: 10) {
      BrowseTitleMenu(title: kind.rawValue, hint: "Chooses which songs by this artist to show",
                      size: 22 * min(1.3, scale), textColor: ink.text, chevronColor: ink.muted) {
        Picker(selection: $kind, label: EmptyView()) {
          ForEach(ArtistSongKind.allCases, id: \.self) { mode in
            if mode != .liked || supportsLikes { Text(mode.rawValue).tag(mode) }
          }
        }.pickerStyle(.inline)
      }
      .menuOrder(.fixed)
      .tint(ink.text)
      if let seeAll {
        BrowseButton(label: "See all \(kind.rawValue.lowercased())", icon: "chevron.right", title: "See All",
                     textColor: ink.text, accentColor: ink.muted, action: seeAll)
          .fixedSize()
      }
    }
    .padding(.horizontal, 22).padding(.top, 28).padding(.bottom, 2)
  }
}

struct JamArtist: View {
  let id: String
  var preview: JamBrowsePreview?
  @State private var pull = JamBannerPull()
  @State private var kind = ArtistSongKind.top
  @State private var liked: Page<TrackSummary>?
  @State private var played: [TrackSummary]?
  @State private var loaded: Query?
  @State private var failed = false
  @State private var retry = 0
  @Environment(\.openJamPage) private var open
  @EnvironmentObject private var client: JamClient
  private var source = JamListSource()

  private struct Query: Equatable {
    let kind: ArtistSongKind
    let revision: Int
    let room: [JamTrackKey]
    let retry: Int
  }

  private func sectionTracks(_ artist: ArtistDetail) -> [TrackSummary]? {
    switch kind {
    case .top: artist.detailPending == true && artist.topTracks.isEmpty ? nil : artist.topTracks
    case .played: played
    case .liked: liked?.items
    }
  }

  private var sectionRemaining: JamSongPages? {
    guard kind == .liked, loaded?.kind == .liked, loaded?.revision == client.libraryRevision,
          let cursor = liked?.nextCursor else { return nil }
    return JamSongPages(cursor: cursor, list: .artistLikes(id))
  }

  var body: some View {
    let query = Query(kind: kind, revision: client.libraryRevision,
                      room: kind == .played ? client.live?.mostListened ?? [] : [], retry: retry)
    JamDetail(load: { try await $0.api.artist(id, wait: $1 > 0, maximum: $1) }, pending: { $0.detailPending == true }, preview: preview,
              banner: true,
              canSeedSimilar: { !$0.blocked && ($0.topTracks.contains(where: \.canSeedSimilar) || $0.ownedReleaseCount > 0) },
              collection: { .artist($0.summary) },
              selection: { JamSelection(tracks: $0.topTracks, context: .artist($0.summary)) }) { artist, bounds, _, refresh in
      artistList(artist, bounds: bounds, refresh: refresh)
    }
    .onChange(of: kind) {
      // Clear section-specific rows, errors and cursors when switching tabs so stale pagination never leaks.
      liked = nil
      played = nil
      loaded = nil
      failed = false
    }
    .task(id: query) {
      guard loaded != query else { return }
      failed = false
      do {
        if let previous = loaded, previous.kind == query.kind, previous.revision != query.revision {
          try await client.waitForLibraryEdits(query.revision)
        }
        switch query.kind {
        case .top: break
        case .played:
          played = try await client.playedByArtist(id, in: query.room)
        case .liked:
          let page = try await client.api.artistLikes(id)
          try Task.checkCancellation()
          liked = page
        }
        guard !Task.isCancelled else { return }
        loaded = query
      } catch {
        if !Task.isCancelled && !(error is CancellationError) { failed = true }
      }
    }
  }

  private func artistList(_ artist: ArtistDetail, bounds: CGSize, refresh: DetailRefresh) -> some View {
    var list = JamListContent()
    var source = self.source
    source.artistPage = artist.id
    var slots = ["header": AnyView(ArtistHeader(artist: artist.summary, bounds: bounds, detail: artist, pull: pull))]
    list.addSection("header", slot: "header")
    let songs = sectionTracks(artist)
    let sectionSelection = JamSelection(tracks: songs ?? [], context: kind.playbackContext(for: artist.summary))
    let remaining = sectionRemaining
    let showsSongs = !artist.topTracks.isEmpty || kind != .top || client.api.supportsLibraryFilters
      || !(client.live?.mostListened.isEmpty ?? true)
    if showsSongs {
      let revision = kind == .top ? refresh.revision : (loaded?.kind == kind ? loaded?.revision : nil)
      list.addSection("topTitle", slot: "topTitle")
      // A boolean destination is popped when a song menu pushes another
      // route onto the tab's path, losing both this list and its scroll position.
      slots["topTitle"] = AnyView(ArtistSongTitle(
        kind: $kind, supportsLikes: client.api.supportsLibraryFilters,
        seeAll: songs == nil ? nil : {
          open(.artistSongs(JamArtistSongList(artist: artist.summary, kind: kind, tracks: sectionSelection.tracks,
                                             nextCursor: remaining?.cursor, revision: revision)))
        }))
      if !sectionSelection.tracks.isEmpty {
        list.addShortSongs(sectionSelection, source: source, width: bounds.width, slots: &slots,
                           indices: Array(sectionSelection.tracks.indices.prefix(5)), remaining: remaining)
      }
      if failed || sectionSelection.tracks.isEmpty {
        list.addSection("status", slot: "status")
        slots["status"] = AnyView(songStatus(loading: songs == nil))
      }
    }
    for section in artist.sections where !section.items.isEmpty {
      let key = section.key.rawValue
      let albums = section.items.prefix(20)
      let more = section.total > albums.count
      list.addTitle(section.title, section: "title:\(key)", top: 28, seeAll: more ? {
        open(.releases(artist.id, section.key, section.title, artist: artist.name, total: section.total))
      } : nil)
      list.addTiles(albums.map(CatalogCollection.album), source: source, width: bounds.width,
                    section: "rail:\(key)", rail: true, showArtist: section.key == .appearsOn, excludingArtist: artist.id)
    }
    if !artist.similar.isEmpty {
      list.addTitle("Similar Artists", section: "similarTitle", top: 28)
      list.addTiles(artist.similar.map(CatalogCollection.artist), source: source, width: bounds.width, section: "similar", rail: true)
    }
    if let bio = artist.bio, !bio.isEmpty {
      list.addTitle("About", section: "aboutTitle", top: 28)
      list.addSection("about", slot: "about")
      slots["about"] = AnyView(ReadMore(text: bio, lines: 3, source: artist.bioUrl).frame(maxWidth: .infinity, alignment: .leading))
    }
    return JamNativeList(content: list, slots: slots, banner: artist.image == nil ? nil : pull)
  }

  @ViewBuilder private func songStatus(loading: Bool) -> some View {
    if failed {
      Button("Couldn’t Load Songs · Try Again") { retry += 1 }
        .buttonStyle(.plain).padding()
    } else if loading {
      JamSkeletonRows(count: 5)
    } else {
      RemoteEmpty(title: "No Songs Yet", symbol: kind.emptySymbol, message: kind.emptyMessage)
    }
  }
}

struct ArtistSongs: View {
  let list: JamArtistSongList
  private var artist: ArtistSummary { list.artist }
  private var kind: ArtistSongKind { list.kind }
  @EnvironmentObject private var client: JamClient
  private var source = JamListSource()
  @State private var topTracks: [TrackSummary]?
  @State private var topLoadedRevision: Int?
  @State private var played: [TrackSummary]?
  @State private var playedLoadedRevision: Int?
  @State private var loading = false
  @State private var failed = false
  @State private var retry = 0

  init(list: JamArtistSongList) {
    self.list = list
    _topLoadedRevision = State(initialValue: list.kind == .top ? list.revision : nil)
  }

  private struct History: Equatable {
    let room: [JamTrackKey]
    let revision: Int
    let retry: Int
  }

  private struct TopRequest: Equatable {
    let revision: Int
    let retry: Int
  }

  var body: some View {
    let context = kind.playbackContext(for: artist)
    if kind == .liked {
      let current = client.libraryRevision
      JamPaged { api, cursor in
        if cursor == nil, let first = list.initialLikes(at: current) { return first }
        return try await api.artistLikes(artist.id, cursor: cursor)
      } content: { tracks, footer in
        page(JamSelection(tracks: tracks, context: context), footer: footer)
      }
    } else if kind == .played {
      // The artist page's task pauses while See All is on top. Keep this
      // page current without replacing its list or resetting the scroll.
      let history = History(room: client.live?.mostListened ?? [], revision: client.libraryRevision, retry: retry)
      let songs = JamSelection(tracks: played ?? list.tracks, context: context)
      page(songs, footer: JamPageFooter(loading: loading, failed: failed) { retry += 1 })
        .task(id: history) {
          loading = true
          failed = false
          defer {
            if !Task.isCancelled && client.libraryRevision == history.revision { loading = false }
          }
          do {
            if let last = playedLoadedRevision, last != history.revision {
              try await client.waitForLibraryEdits(history.revision)
            }
            let tracks = try await client.playedByArtist(artist.id, in: history.room)
            try Task.checkCancellation()
            guard client.libraryRevision == history.revision else { return }
            played = tracks
            playedLoadedRevision = history.revision
          } catch {
            if !Task.isCancelled && !(error is CancellationError) && client.libraryRevision == history.revision {
              failed = true
            }
          }
        }
    } else {
      let topRequest = TopRequest(revision: client.libraryRevision, retry: retry)
      let songs = JamSelection(tracks: topTracks ?? list.tracks, context: context)
      page(songs, footer: JamPageFooter(loading: loading, failed: failed) { retry += 1 })
        .task(id: topRequest) {
          let revision = topRequest.revision
          guard topLoadedRevision != revision || failed else { return }
          loading = true
          failed = false
          defer {
            if !Task.isCancelled && client.libraryRevision == revision { loading = false }
          }
          do {
            if let previous = topLoadedRevision, previous != revision {
              try await client.waitForLibraryEdits(revision)
            }
            let detail = try await client.api.artist(artist.id, wait: false)
            try Task.checkCancellation()
            guard client.libraryRevision == revision else { return }
            topTracks = detail.topTracks
            topLoadedRevision = revision
          } catch {
            if !Task.isCancelled && !(error is CancellationError) && client.libraryRevision == revision {
              failed = true
            }
          }
        }
    }
  }

  private func page(_ songs: JamSelection, footer: JamPageFooter? = nil) -> some View {
    // Use a generated cover, as in the phone's artist mixes. This is a local
    // selection and never creates or saves a mix on the host's account.
    let title = "\(artist.name)\u{00A0}· \(kind.rawValue)"
    let covers = songs.tracks.compactMap { $0.album?.artwork }
    let mix = MixSummary(id: artist.id, name: title, artworks: covers, trackCount: songs.tracks.count, custom: true)
    let complete = footer?.complete ?? true
    let remaining = kind == .liked ? footer?.cursor.map { JamSongPages(cursor: $0, list: .artistLikes(artist.id)) } : nil
    return GeometryReader { bounds in
      JamNativeList(content: rows(songs, remaining: remaining), slots: [
        "header": AnyView(JamListHeader(item: .mix(mix, playedAt: nil, pinned: false), width: bounds.size.width,
                                        byline: kind.byline(host: client.live?.hostName))),
        "footer": complete
          ? AnyView(JamListFooter(count: songs.tracks.count, durationMs: songs.tracks.reduce(0) { $0 + $1.durationMs },
                                  message: kind.emptyMessage))
          : (songs.tracks.isEmpty && footer?.loading == true ? AnyView(JamSkeletonRows()) : AnyView(footer))
      ], endRows: 25, onEnd: footer?.loadMore)
    }
    .environment(\.jamArtworkPage, true)
    .background { JamBackdrop(artwork: mix.artworks.first ?? artist.image) }
    .jamPageChrome {
      let playable = songs.tracks.filter(\.playableInJam)
      let canSave = complete && client.canEditLibrary && (1...1_000).contains(playable.count)
      if canSave || remaining != nil || !playable.isEmpty {
        JamPageMenu(label: "More options for \(title)") {
          JamPlayActions(selection: songs, remaining: remaining)
          if canSave {
            Section {
              Button {
                client.playlistPicker = JamPlaylistPicker(tracks: playable, newName: "\(artist.name) · \(kind.rawValue)")
              } label: { Label("Save as Playlist", systemImage: "text.badge.plus") }
            }
          }
        }
      }
    }
  }

  private func rows(_ songs: JamSelection, remaining: JamSongPages?) -> JamListContent {
    var list = JamListContent()
    list.addSongs(songs, source: source, slot: "header", remaining: remaining)
    list.addSection("footer", slot: "footer")
    return list
  }
}

private struct ArtistHeader: View {
  let artist: ArtistSummary
  let bounds: CGSize
  var detail: ArtistDetail?
  var pull: JamBannerPull?
  @Environment(\.jamBackdropEdge) private var edge
  @Environment(\.colorScheme) private var scheme
  @Environment(\.jamPageLayout) private var layout
  @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 40
  private var ink = CatalogInk()

  private var facts: String {
    guard let detail else { return "" }
    return ([detail.disambiguation].compactMap { $0 } + detail.genres.prefix(2)).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private var summary: String {
    guard let detail else { return "" }
    let kinds: [ArtistSectionKey: String] = [.album: "album", .mixtape: "mixtape", .ep: "EP", .single: "single",
                                            .live: "live album", .compilation: "compilation", .soundtrack: "soundtrack"]
    return detail.sections.compactMap { section -> String? in
      guard section.total > 0, let noun = kinds[section.key] else { return nil }
      return plural(section.total, noun)
    }.prefix(3).joined(separator: " · ")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let image = artist.image {
        ZStack(alignment: .bottomLeading) {
          banner(image)
          name.lineLimit(2).allowsHitTesting(false)
        }
      } else {
        name.lineLimit(3).padding(.top, 18)
      }
      if !facts.isEmpty {
        Text(facts).font(.footnote.weight(.semibold)).foregroundStyle(ink.muted)
          .padding(.horizontal, 22).padding(.top, 10)
      }
      if !summary.isEmpty {
        Text(summary).font(.subheadline).foregroundStyle(ink.muted)
          .padding(.horizontal, 22).padding(.top, 2)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var name: some View {
    Text(artist.name)
      .font(.system(size: titleSize, weight: .heavy))
      .tracking(-1.2).foregroundStyle(ink.text)
      .padding(.horizontal, 22)
      .accessibilityAddTraits(.isHeader)
  }

  private func banner(_ image: Artwork) -> some View {
    let width = max(1, bounds.width)
    let wide = width >= 700
    let height = JamPageLayout.banner(width: width, height: bounds.height)
    let side = max(width, height)
    let ratio = height / width
    let focus: CGFloat = wide && ratio < 1 ? (100 * min(1, max(0, (0.40 - ratio / 2) / (1 - ratio)))).rounded() / 100 : 0.30
    return CoverButton(artwork: image, title: artist.name, radius: 0) {
      JamCover(artwork: image, size: 1200, radius: 0)
        .frame(width: side, height: side)
        .offset(y: (height - side) * (focus - 0.5))
        .frame(width: width, height: height)
        .clipped()
        .overlay(alignment: .top) {
          let scrim = edge ?? (scheme == .dark ? Color.black : .white)
          LinearGradient(colors: [scrim.opacity(0.60), scrim.opacity(0)],
                         startPoint: .top, endPoint: .bottom)
            .frame(height: (layout?.top ?? 0) + 84)
        }
        .mask {
          LinearGradient(stops: [.init(color: .black, location: 0),
                                 .init(color: .black, location: height < width ? 0.64 : 0.52),
                                 .init(color: .black.opacity(0.55), location: height < width ? 0.86 : 0.8),
                                 .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
        }
        .modifier(BannerStretch(pull: pull, height: height))
    }
  }
}

private struct BannerStretch: ViewModifier {
  let pull: JamBannerPull?
  let height: CGFloat
  @Environment(\.accessibilityReduceMotion) private var reduce

  func body(content: Content) -> some View {
    let distance = reduce ? 0 : pull?.distance ?? 0
    content.scaleEffect(1 + distance / max(1, height), anchor: .bottom)
  }
}

private struct ReadMore: View {
  let text: String
  let lines: Int
  var source: String?
  @State private var expanded = false
  @State private var collapsedHeight: CGFloat = 0
  @State private var fullHeight: CGFloat = 0
  @State private var reading = false
  private var ink = CatalogInk()

  private var truncated: Bool { fullHeight > collapsedHeight + 1 }

  var body: some View {
    let link = JamBrowseLink.source(source)
    VStack(alignment: .leading, spacing: 0) {
      Text(text)
        .lineLimit(expanded ? nil : lines)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
          GeometryReader { container in
            let width = container.size.width
            if width > 0 {
              ZStack(alignment: .topLeading) {
                Text(text)
                  .lineLimit(lines)
                  .fixedSize(horizontal: false, vertical: true)
                  .frame(width: width, alignment: .leading)
                  .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { collapsedHeight = $0 }
                Text(text)
                  .lineLimit(nil)
                  .fixedSize(horizontal: false, vertical: true)
                  .frame(width: width, alignment: .leading)
                  .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
              }
              .hidden()
              .accessibilityHidden(true)
            }
          }
        }
        .contentShape(Rectangle())
        .onTapGesture { if truncated { toggle() } }
      if truncated || link != nil {
        HStack(spacing: 12) {
          if truncated {
            Button(action: toggle) {
              Text(expanded ? "Less" : "More")
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityHint(expanded ? "Shows less" : "Shows the whole text")
          }
          if let url = link {
            Button {
              UISelectionFeedbackGenerator().selectionChanged()
              reading = true
            } label: {
              Text("Read more")
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityAddTraits(.isLink)
            .accessibilityRemoveTraits(.isButton)
            .fullScreenCover(isPresented: $reading) { BiographyBrowser(url: url).ignoresSafeArea() }
          }
        }
        .font(.subheadline.weight(.semibold))
        .buttonStyle(.plain)
      }
    }
    .font(.subheadline).foregroundStyle(ink.muted)
    .padding(.horizontal, 22).padding(.top, 4)
    .onChange(of: truncated) { _, clipped in
      if !clipped { expanded = false }
    }
  }

  private func toggle() {
    UISelectionFeedbackGenerator().selectionChanged()
    expanded.toggle()
  }
}

/// Match the installed app's WebBrowser.openBrowserAsync while keeping the
/// artist page, including its expanded biography and scroll position, in place.
private struct BiographyBrowser: UIViewControllerRepresentable {
  let url: URL
  @Environment(\.dismiss) private var dismiss

  func makeCoordinator() -> Coordinator { Coordinator(dismiss: dismiss) }

  func makeUIViewController(context: Context) -> SFSafariViewController {
    let configuration = SFSafariViewController.Configuration()
    configuration.barCollapsingEnabled = false
    let browser = SFSafariViewController(url: url, configuration: configuration)
    browser.dismissButtonStyle = .done
    browser.delegate = context.coordinator
    return browser
  }

  func updateUIViewController(_ browser: SFSafariViewController, context: Context) {}

  final class Coordinator: NSObject, SFSafariViewControllerDelegate {
    let dismiss: DismissAction
    init(dismiss: DismissAction) { self.dismiss = dismiss }
    func safariViewControllerDidFinish(_ controller: SFSafariViewController) { dismiss() }
  }
}
