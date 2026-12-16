import SwiftUI

private struct JamDetail<Item: Decodable & Sendable, Content: View>: View {
  let load: (JamAPI, Bool) async throws -> Item
  let pending: KeyPath<Item, Bool?>
  let collection: (Item) -> CatalogCollection
  let selection: (Item) -> JamSelection
  @ViewBuilder let content: (Item, CGSize, JamSelection) -> Content
  @EnvironmentObject private var client: JamClient
  @State private var value: Item?
  @State private var failed = false
  @State private var retry = 0

  var body: some View {
    let item = value.map(collection)
    GeometryReader { bounds in
      List {
        if let value {
          content(value, bounds.size, selection(value))
          if failed {
            Button("Try Again") { retry += 1 }.padding().catalogRow()
          } else if value[keyPath: pending] == true {
            ProgressView().frame(maxWidth: .infinity).padding().catalogRow()
          }
        }
      }
      .catalogList()
      .ignoresSafeArea(.container, edges: item?.isArtist == true && item?.artwork != nil ? .top : [])
    }
    .environment(\.jamArtworkPage, true)
    .background { JamBackdrop(artwork: item?.artwork) }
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

private struct CoverButton<Content: View>: View {
  let artwork: Artwork?
  @ViewBuilder let content: () -> Content
  @State private var presenting = false

  var body: some View {
    Button { presenting = true } label: { content() }
      .buttonStyle(.plain)
      .disabled(artwork == nil)
      .accessibilityLabel("View Artwork")
      .fullScreenCover(isPresented: $presenting) {
        NavigationStack {
          JamCover(artwork: artwork, size: 1200, radius: 0)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { JamBackdrop(artwork: artwork) }
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button { presenting = false } label: { Label("Close", systemImage: "xmark") }
              }
            }
        }
        .tint(.primary)
      }
  }
}

struct JamAlbum: View {
  let id: String
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    JamDetail(load: { try await $0.album(id, wait: $1) }, pending: \AlbumDetail.detailPending,
              collection: { .album($0.summary) },
              selection: { JamSelection(tracks: $0.tracks, context: .album($0.summary)) }) { album, bounds, selection in
      AlbumHeader(album: album, width: bounds.width)
        .padding(.horizontal, 22)
        .padding(.top, size.isAccessibilitySize ? 12 : 8)
        .padding(.bottom, 22)
        .catalogRow()
      let discs = album.discs.filter { !$0.tracks.isEmpty }
      ForEach(discs.indices, id: \.self) { discIndex in
        let disc = discs[discIndex]
        let offset = discs.prefix(discIndex).reduce(0) { $0 + $1.tracks.count }
        if discs.count > 1 {
          Text(["Disc \(disc.disc)", disc.title].compactMap { $0 }.joined(separator: " · "))
            .font(.headline).accessibilityAddTraits(.isHeader)
            .padding(.horizontal, 22).padding(.top, discIndex == 0 ? 0 : 20).padding(.bottom, 8)
            .catalogRow()
        }
        ForEach(disc.tracks.indices, id: \.self) { index in
          SongRow(selection: selection, index: offset + index, number: disc.tracks[index].position ?? index + 1,
                  albumCredit: album.artistCredit)
        }
      }
      AlbumFooter(album: album).catalogRow()
      if let text = album.description, !text.isEmpty {
        ReadMore(text: text, lines: 6).padding(.top, 18).catalogRow()
      }
      let versions = album.versions.filter { $0.id != album.id }
      if !versions.isEmpty {
        AlbumShelf(title: "Other Versions", albums: versions, width: bounds.width)
      }
      if let more = album.moreBy, !more.albums.isEmpty {
        AlbumShelf(title: "More by \(more.artist.name)", albums: more.albums, width: bounds.width,
                   page: .artist(more.artist.id))
      }
    }
  }
}

private struct AlbumHeader: View {
  let album: AlbumDetail
  let width: CGFloat
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  private var ink = CatalogInk()

  private var centered: Bool { size.isAccessibilitySize }
  private var wide: Bool { width >= 700 && !centered }
  private var gap: CGFloat { wide ? 28 : 16 }
  private var side: CGFloat {
    if centered { return min(238, floor(width * 0.60)) }
    if wide { return min(360, max(240, (width * 0.25).rounded())) }
    return min(220, max(0, floor((width - 44) * 0.46)))
  }
  private var explicit: Bool { album.tracks.contains { $0.explicit == true } }
  private var facts: String {
    [album.type == .album ? nil : albumTypeLabel(album.type), album.genres.first, album.year.map(String.init)]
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
    if !centered && fitsBeside {
      HStack(spacing: gap) { cover; metadata }
        .frame(maxWidth: .infinity, alignment: .leading)
    } else {
      VStack(alignment: centered ? .center : .leading, spacing: centered ? 21 : 16) { cover; metadata }
        .frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
    }
  }

  private var cover: some View {
    CoverButton(artwork: album.artwork) {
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

private struct AlbumFooter: View {
  let album: AlbumDetail
  private var ink = CatalogInk()

  private var count: String {
    let songs = plural(album.trackCount, "song")
    guard album.durationMs > 0 else { return songs }
    let minutes = max(1, Int((Double(album.durationMs) / 60_000).rounded()))
    let time = [minutes >= 60 ? plural(minutes / 60, "hour") : nil, minutes % 60 > 0 ? plural(minutes % 60, "minute") : nil]
    return songs + ", " + time.compactMap { $0 }.joined(separator: " ")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      if let date = album.releaseDate.flatMap(formatReleaseDate) { Text(date) }
      if album.trackCount > 0 { Text(count) }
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
  @State private var allSongs = false

  var body: some View {
    JamDetail(load: { try await $0.artist(id, wait: $1) }, pending: \ArtistDetail.detailPending,
              collection: { .artist($0.summary) },
              selection: { JamSelection(tracks: $0.topTracks, context: .artist($0.summary)) }) { artist, bounds, selection in
      ArtistHeader(artist: artist, bounds: bounds).catalogRow()
      if !artist.topTracks.isEmpty {
        ShelfHeading(title: "Top Songs", seeAll: artist.topTracks.count > 5 ? { allSongs = true } : nil)
          .catalogRow()
        ForEach(artist.topTracks.indices.prefix(5), id: \.self) { index in
          SongRow(selection: selection, index: index)
        }
      }
      ForEach(artist.sections, id: \.key) { section in
        if !section.items.isEmpty {
          let more = section.total > min(section.items.count, 20)
          AlbumShelf(title: section.title, albums: Array(section.items.prefix(20)), width: bounds.width,
                     page: more ? .releases(artist.id, section.key, section.title) : nil, showArtist: section.key == .appearsOn)
        }
      }
      if !artist.similar.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          ShelfHeading(title: "Similar Artists")
          CollectionShelf(width: bounds.width, artists: true) { side in
            ForEach(artist.similar) { item in CollectionTile(collection: .artist(item), side: side) }
          }
        }
        .catalogRow()
      }
      if let bio = artist.bio, !bio.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          ShelfHeading(title: "About")
          ReadMore(text: bio, lines: 3)
        }
        .catalogRow()
      }
    }
    .navigationDestination(isPresented: $allSongs) { ArtistSongs(id: id) }
  }
}

private struct ArtistSongs: View {
  let id: String

  var body: some View {
    JamDetail(load: { try await $0.artist(id, wait: $1) }, pending: \ArtistDetail.detailPending,
              collection: { .artist($0.summary) },
              selection: { JamSelection(tracks: $0.topTracks, context: .artist($0.summary)) }) { artist, _, selection in
      VStack(alignment: .leading, spacing: 4) {
        Text("Top Songs").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
        Text(artist.name).font(.title3)
      }
      .padding(.horizontal, 22).padding(.vertical, 18)
      .catalogRow()
      ForEach(artist.topTracks.indices, id: \.self) { index in
        SongRow(selection: selection, index: index)
      }
    }
  }
}

private struct ArtistHeader: View {
  let artist: ArtistDetail
  let bounds: CGSize
  @Environment(\.colorScheme) private var scheme
  @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 40
  private var ink = CatalogInk()

  private var facts: String {
    ([artist.disambiguation].compactMap { $0 } + artist.genres.prefix(2)).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private var summary: String {
    let kinds: [ArtistSectionKey: String] = [.album: "album", .mixtape: "mixtape", .ep: "EP", .single: "single",
                                            .live: "live album", .compilation: "compilation", .soundtrack: "soundtrack"]
    return artist.sections.compactMap { section -> String? in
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
          .padding(.horizontal, 22).padding(.top, 7)
      }
      if !summary.isEmpty {
        Text(summary).font(.subheadline).foregroundStyle(ink.muted)
          .padding(.horizontal, 22).padding(.top, 5)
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
    return CoverButton(artwork: image) {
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

private struct ShelfHeading: View {
  let title: String
  var seeAll: (() -> Void)?
  private var ink = CatalogInk()

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text(title).font(.title2.bold()).foregroundStyle(ink.text).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
      if let seeAll {
        Button(action: seeAll) {
          HStack(spacing: 4) {
            Text("See All")
            Image(systemName: "chevron.right").imageScale(.small)
          }
        }
          .font(.subheadline).foregroundStyle(ink.muted)
          .buttonStyle(.plain)
          .accessibilityLabel("See All \(title)")
      }
    }
    .padding(.horizontal, 22).padding(.top, 28).padding(.bottom, 10)
  }
}

private struct AlbumShelf: View {
  let title: String
  let albums: [AlbumSummary]
  let width: CGFloat
  var page: JamPage?
  var showArtist = false
  @Environment(\.openJamPage) private var open

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ShelfHeading(title: title, seeAll: page.map { page in { open(page) } })
      CollectionShelf(width: width, artists: false) { side in
        ForEach(albums) { album in
          CollectionTile(collection: .album(album), side: side, showArtist: showArtist)
        }
      }
    }
    .catalogRow()
  }
}

private struct CollectionShelf<Content: View>: View {
  let width: CGFloat
  let artists: Bool
  @ViewBuilder let content: (CGFloat) -> Content
  @Environment(\.dynamicTypeSize) private var size

  private var side: CGFloat {
    if size.isAccessibilitySize { return max(1, (width - 44) * 0.72) }
    guard width >= 700 else { return artists ? 110 : 131 }
    let columns = max(3, ((width - 44 + 12) / (artists ? 162 : 192)).rounded())
    return floor((width - 44 - (columns - 1) * 12) / columns)
  }

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      LazyHStack(alignment: .top, spacing: 12) { content(side) }
        .padding(.horizontal, 22)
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
    .font(.body).foregroundStyle(ink.text)
    .padding(.horizontal, 22)
  }
}

struct JamReleases: View {
  let id: String
  let section: ArtistSectionKey
  let title: String
  @EnvironmentObject private var client: JamClient
  @Environment(\.dynamicTypeSize) private var size
  @State private var albums: [AlbumSummary] = []
  @State private var cursor: String?
  @State private var load = 0
  @State private var completed: Int?
  @State private var loading = true
  @State private var failed = false

  var body: some View {
    GeometryReader { bounds in
      let width = max(1, bounds.size.width - 44)
      let columns = size.isAccessibilitySize ? 1 : max(2, Int(((width + 12) / 192).rounded()))
      let side = max(1, floor((width + 12) / CGFloat(columns)) - 12)
      ScrollView {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: 12, alignment: .top), count: columns), spacing: 19) {
          ForEach(albums) { album in
            CollectionTile(collection: .album(album), side: side, showArtist: section == .appearsOn)
          }
        }
        .padding(.vertical, 16)
        if loading {
          ProgressView().frame(maxWidth: .infinity)
        } else if failed || cursor != nil {
          Button(failed ? "Try Again" : "Show More") { load += 1 }.padding()
        }
      }
      .frame(maxWidth: .infinity)
    }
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
