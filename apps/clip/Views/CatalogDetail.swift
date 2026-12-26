import SwiftUI

/// Reuse the finished page's header while its details load. No menu, heart
/// or playback action is available until the host answers for this page.
struct JamCollectionPreview: View {
  let item: LibraryItem
  let bounds: CGSize
  @State private var waiting = false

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
      if waiting {
        ProgressView().accessibilityLabel("Loading music")
          .frame(maxWidth: .infinity).padding(.top, 20)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .task {
      do {
        try await Task.sleep(for: .milliseconds(300))
        waiting = true
      } catch {}
    }
  }
}

private struct JamDetail<Item: Decodable & Sendable, Content: View>: View {
  let load: (JamAPI, Bool) async throws -> Item
  let pending: KeyPath<Item, Bool?>
  var preview: JamBrowsePreview?
  var banner = false
  let collection: (Item) -> CatalogCollection
  let selection: (Item) -> JamSelection
  @ViewBuilder let content: (Item, CGSize, JamSelection) -> Content
  @EnvironmentObject private var client: JamClient
  @State private var value: Item?
  @State private var loadedRevision: Int?
  @State private var failed = false
  @State private var retry = 0

  var body: some View {
    let item = value.map(collection)
    let summary = value == nil && !failed ? preview?.summary(at: client.libraryRevision) : nil
    GeometryReader { bounds in
      if let value {
        content(value, bounds.size, selection(value))
          .ignoresSafeArea(.container, edges: banner && item?.artwork != nil ? .top : [])
          .safeAreaInset(edge: .bottom, spacing: 0) {
            if failed {
              Button("Try Again") { retry += 1 }.padding()
            } else if value[keyPath: pending] == true {
              ProgressView().padding()
            }
          }
      } else if let summary {
        JamCollectionPreview(item: summary, bounds: bounds.size)
          .ignoresSafeArea(.container, edges: banner && summary.previewArtwork != nil ? .top : [])
      } else {
        Color.clear
      }
    }
    .environment(\.jamArtworkPage, true)
    .background { JamBackdrop(artwork: item?.artwork ?? summary?.previewArtwork) }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.visible, for: .navigationBar)
    .toolbarBackground(.hidden, for: .navigationBar)
    .toolbar {
      if let value, let item {
        ToolbarItem(placement: .navigationBarTrailing) {
          JamHeart(item: item.item)
        }
        ToolbarItem(placement: .navigationBarTrailing) {
          Menu {
            CollectionActions(collection: item, selection: selection(value))
          } label: { Image(systemName: "ellipsis") }
          .menuOrder(.fixed)
          .accessibilityLabel("Options for \(item.title)")
        }
      }
    }
    .tint(.primary)
    .overlay {
      if value == nil && summary == nil {
        if failed {
          RemoteEmpty(title: "Can’t Load Music", symbol: "music.note", message: "Try again in a moment.") {
            Button("Retry") { retry += 1 }
          }
        } else { ProgressView() }
      }
    }
    .task(id: [retry, client.libraryRevision]) {
      let revision = client.libraryRevision
      if let value, loadedRevision == revision, value[keyPath: pending] != true { return }
      failed = false
      do {
        repeat {
          let result = try await load(client.api, value?[keyPath: pending] == true)
          try Task.checkCancellation()
          value = result
          loadedRevision = revision
        } while value?[keyPath: pending] == true
      } catch { if !Task.isCancelled { failed = true } }
    }
  }
}

struct JamAlbum: View {
  let id: String
  var preview: JamBrowsePreview?
  @Environment(\.openJamPage) private var open
  private var source = JamListSource()

  var body: some View {
    JamDetail(load: { try await $0.album(id, wait: $1) }, pending: \AlbumDetail.detailPending, preview: preview,
              collection: { .album($0.summary) },
              selection: { JamSelection(tracks: $0.tracks, context: .album($0.summary)) }) { album, bounds, selection in
      albumList(album, width: bounds.width, selection: selection)
    }
  }

  private func albumList(_ album: AlbumDetail, width: CGFloat, selection: JamSelection) -> some View {
    var list = JamListContent()
    var slots = [String: AnyView]()
    list.addSection("header", slot: "header")
    slots["header"] = AnyView(AlbumHeader(album: album.summary, width: width, detail: album))
    // The page's context includes every disc. A row needs its absolute position even
    // when the same recording appears several times or earlier tracks can't play.
    let discs = album.discs.filter { !$0.tracks.isEmpty }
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
      list.addTitle("More by \(more.artist.name)", section: "moreTitle", top: 28, seeAll: { open(.artist(more.artist.id)) })
      list.addTiles(more.albums.map(CatalogCollection.album), source: source, width: width, section: "more", rail: true)
    }
    return JamNativeList(content: list, slots: slots)
  }
}

func jamCollectionCoverSide(_ width: CGFloat, centered: Bool) -> CGFloat {
  if centered { return min(238, floor(width * 0.60)) }
  if width >= 700 { return min(360, max(240, (width * 0.25).rounded())) }
  return min(220, max(0, floor((width - 44) * 0.46)))
}

private struct AlbumHeader: View {
  let album: AlbumSummary
  let width: CGFloat
  var detail: AlbumDetail?
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  private var ink = CatalogInk()

  private var centered: Bool { size.isAccessibilitySize }
  private var wide: Bool { width >= 700 && !centered }
  private var gap: CGFloat { wide ? 28 : 16 }
  private var side: CGFloat { jamCollectionCoverSide(width, centered: centered) }
  private var explicit: Bool { detail?.tracks.contains { $0.explicit == true } == true }
  private var facts: String {
    [album.type == .album ? nil : albumTypeLabel(album.type), detail?.genres.first, album.year.map(String.init)]
      .compactMap { $0 }.joined(separator: " · ")
  }

  // Use the same estimate as AlbumMetadata.titleFitsBeside. A long title
  // gets the full page width below the cover from the very first layout.
  private var fitsBeside: Bool {
    let column = width - 44 - side - gap
    func lines(_ count: Int, _ points: CGFloat, _ weight: CGFloat) -> CGFloat {
      ceil(CGFloat(count) / max(1, floor(column / (points * scale * weight))))
    }
    let title = lines(album.title.utf16.count + (explicit ? 3 : 0), wide ? 34 : 24, 0.56)
    let artist = min(2, lines(album.artistCredit.utf16.count, wide ? 22 : 18, 0.52))
    let height = title * (wide ? 41 : 29) + artist * (wide ? 28 : 23) + (wide ? 44 : 40)
    return column > 0 && title <= 4 && height * scale + 8 <= side
  }

  var body: some View {
    Group {
      if !centered && fitsBeside {
        HStack(spacing: gap) { cover; metadata }
          .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        VStack(alignment: centered ? .center : .leading, spacing: centered ? 21 : 16) { cover; metadata }
          .frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
      }
    }
    .padding(.horizontal, 22).padding(.top, centered ? 6 : 8).padding(.bottom, 22)
  }

  private var cover: some View {
    CoverButton(artwork: album.artwork, title: album.title, credit: album.artistCredit) {
      JamCover(artwork: album.artwork, size: wide ? 1200 : 600, radius: wide || centered ? 12 : 9)
        .frame(width: side, height: side)
        .shadow(color: .black.opacity(centered ? 0.42 : (wide ? 0.34 : 0.28)),
                radius: centered ? 22 : (wide ? 20 : 14), y: centered ? 12 : (wide ? 10 : 6))
    }
  }

  private var metadata: some View {
    VStack(alignment: centered ? .center : .leading, spacing: 0) {
      CatalogTitle(title: album.title, explicit: explicit)
        .font(.system(size: (wide ? 34 : (centered ? 28 : 24)) * scale, weight: .bold))
        .tracking(-0.4)
        .accessibilityAddTraits(.isHeader)
      if !album.artistCredit.isEmpty {
        Group {
          if album.artists.count == 1, let artist = album.artists.first {
            Button { open(.artist(artist.id)) } label: { artistLabel }
          } else if !album.artists.isEmpty {
            Menu {
              ForEach(album.artists) { artist in
                Button(artist.name) { open(.artist(artist.id)) }
              }
            } label: { artistLabel }
          } else { Text(album.artistCredit) }
        }
        .font(.system(size: (wide ? 22 : (centered ? 20 : 18)) * scale))
        .lineLimit(2)
        .padding(.top, 3)
        .buttonStyle(.plain)
      }
      if !facts.isEmpty {
        Text(facts)
          .font(wide ? .subheadline.weight(.semibold) : .footnote.weight(.semibold))
          .lineLimit(2).foregroundStyle(ink.muted).padding(.top, 8)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .foregroundStyle(ink.text)
    .multilineTextAlignment(centered ? .center : .leading)
  }

  private var artistLabel: some View {
    HStack(spacing: 4) {
      Text(album.artistCredit)
      Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(ink.muted)
    }
    .contentShape(Rectangle())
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

struct JamArtist: View {
  let id: String
  var preview: JamBrowsePreview?
  @State private var allSongs = false
  @Environment(\.openJamPage) private var open
  private var source = JamListSource()

  var body: some View {
    JamDetail(load: { try await $0.artist(id, wait: $1) }, pending: \ArtistDetail.detailPending, preview: preview, banner: true,
              collection: { .artist($0.summary) },
              selection: { JamSelection(tracks: $0.topTracks, context: .artist($0.summary)) }) { artist, bounds, selection in
      artistList(artist, bounds: bounds, selection: selection)
    }
  }

  private func artistList(_ artist: ArtistDetail, bounds: CGSize, selection: JamSelection) -> some View {
    var list = JamListContent()
    var slots = ["header": AnyView(ArtistHeader(artist: artist.summary, bounds: bounds, detail: artist))]
    list.addSection("header", slot: "header")
    if !artist.topTracks.isEmpty {
      list.addTitle("Top Songs", section: "topTitle", top: 40, seeAll: artist.topTracks.count > 5 ? { allSongs = true } : nil)
      list.addShortSongs(selection, source: source, width: bounds.width, slots: &slots,
                         indices: Array(artist.topTracks.indices.prefix(5)))
    }
    for section in artist.sections where !section.items.isEmpty {
      let key = section.key.rawValue
      let albums = section.items.prefix(20)
      let more = section.total > albums.count
      list.addTitle(section.title, section: "title:\(key)", top: 28, seeAll: more ? {
        open(.releases(artist.id, section.key, section.title))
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
      slots["about"] = AnyView(ReadMore(text: bio, lines: 3).frame(maxWidth: .infinity, alignment: .leading))
    }
    return JamNativeList(content: list, slots: slots)
      .navigationDestination(isPresented: $allSongs) {
        ArtistSongs(artist: artist, selection: selection)
      }
  }
}

private struct ArtistSongs: View {
  let artist: ArtistDetail
  let selection: JamSelection
  @EnvironmentObject private var client: JamClient
  private var source = JamListSource()

  var body: some View {
    // Top Songs uses the same made cover as a mix. Its artwork and name are
    // display metadata only. Playback keeps the artist context and track order.
    let title = "\(artist.name)\u{00A0}· Top Songs"
    let mix = MixSummary(id: artist.id, name: title, artworks: artist.topTracks.compactMap { $0.album?.artwork },
                         trackCount: artist.topTracks.count, custom: true)
    GeometryReader { bounds in
      JamNativeList(content: songs, slots: [
        "header": AnyView(JamListHeader(item: .mix(mix, playedAt: nil, pinned: false), width: bounds.size.width,
                                        byline: "Updates with the artist’s top songs")),
        "footer": AnyView(JamListFooter(count: artist.topTracks.count,
                                        durationMs: artist.topTracks.reduce(0) { $0 + $1.durationMs }))
      ])
    }
    .environment(\.jamArtworkPage, true)
    .background { JamBackdrop(artwork: mix.artworks.first ?? artist.image) }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.visible, for: .navigationBar)
    .toolbarBackground(.hidden, for: .navigationBar)
    .toolbar {
      ToolbarItem(placement: .navigationBarTrailing) {
        Menu {
          JamPlayActions(selection: selection)
          if client.canEditLibrary && !selection.tracks.isEmpty && selection.tracks.count <= 1_000 {
            Button {
              client.playlistPicker = JamPlaylistPicker(tracks: selection.tracks, newName: "\(artist.name) · Top Songs")
            } label: { Label("Save as Playlist", systemImage: "text.badge.plus") }
          }
        } label: { Image(systemName: "ellipsis") }
        .menuOrder(.fixed)
        .accessibilityLabel("Options for \(title)")
      }
    }
    .tint(.primary)
  }

  private var songs: JamListContent {
    var list = JamListContent()
    list.addSongs(selection, source: source, slot: "header")
    list.addSection("footer", slot: "footer")
    return list
  }
}

private struct ArtistHeader: View {
  let artist: ArtistSummary
  let bounds: CGSize
  var detail: ArtistDetail?
  @Environment(\.colorScheme) private var scheme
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
        name.lineLimit(3).padding(.top, 6)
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
    let height = (wide ? max(480, min(width * 0.5625, bounds.height * 0.62)) : min(width * 1.12, 480)).rounded()
    let side = max(width, height)
    let ratio = height / width
    let focus: CGFloat = wide && ratio < 1 ? min(1, max(0, (0.40 - ratio / 2) / (1 - ratio))) : 0.30
    return CoverButton(artwork: image, title: artist.name) {
      JamCover(artwork: image, size: 1200, radius: 0)
        .frame(width: side, height: side)
        .offset(y: (height - side) * (focus - 0.5))
        .frame(width: width, height: height)
        .clipped()
        .overlay {
          LinearGradient(colors: [(scheme == .dark ? Color.black : .white).opacity(0.25), .clear, .clear],
                         startPoint: .top, endPoint: .bottom)
        }
        .mask {
          LinearGradient(stops: [.init(color: .black, location: 0),
                                 .init(color: .black, location: wide ? 0.64 : 0.52),
                                 .init(color: .black.opacity(0.55), location: wide ? 0.86 : 0.8),
                                 .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
        }
    }
  }
}

private struct ReadMore: View {
  let text: String
  let lines: Int
  @State private var expanded = false
  @State private var truncated = false
  private var ink = CatalogInk()

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(text).lineLimit(expanded ? nil : lines)
        .fixedSize(horizontal: false, vertical: true)
        .background {
          GeometryReader { visible in
            Text(text).fixedSize(horizontal: false, vertical: true)
              .background {
                GeometryReader { full in
                  let clipped = full.size.height > visible.size.height + 1
                  Color.clear.task(id: clipped) { if !expanded { truncated = clipped } }
                }
              }
              .hidden()
          }
        }
      if truncated || expanded {
        Button(expanded ? "Less" : "More") { expanded.toggle() }
          .font(.subheadline.weight(.semibold)).buttonStyle(.plain)
      }
    }
    .font(.subheadline).foregroundStyle(ink.muted)
    .padding(.horizontal, 22).padding(.top, 4)
  }
}

struct JamReleases: View {
  let id: String
  let section: ArtistSectionKey
  let title: String
  private var source = JamListSource()

  var body: some View {
    JamPaged(load: { try await $0.releases(id, section: section, cursor: $1) }) { albums, footer in
      GeometryReader { bounds in
        releases(albums, width: bounds.size.width, footer: footer)
      }
    }
    .navigationTitle(title)
    .toolbar(.visible, for: .navigationBar)
  }

  private func releases(_ albums: [AlbumSummary], width: CGFloat, footer: JamPageFooter) -> some View {
    var list = JamListContent()
    list.addTiles(albums.map(CatalogCollection.album), source: source, width: width, section: "releases",
                  showArtist: section == .appearsOn, excludingArtist: id)
    list.addSection("footer", slot: "footer")
    return JamNativeList(content: list, slots: ["footer": AnyView(footer)], onEnd: footer.loadMore)
  }
}
