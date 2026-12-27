import SwiftUI

/// A native page's order, row contents and stable event targets. It goes
/// straight into the installed app's ListRegistry without a JSON round trip.
@MainActor
struct JamListContent {
  var sections: [SectionSpec] = []
  var items: [String: ItemContent] = [:]
  var windowedItems: (([String: [Int]]) -> [String: ItemContent])?
  var home: String?
  var snapsToHome = false
  var bottomPadding = 24.0
  var swipes: [String: SwipeSpec] = [:]
  var fullSwipe: [String] = []
  var action: (String, String, String?) -> Void = { _, _, _ in }
  var menu: (String, String) -> [MenuEntry] = { _, _ in [] }
  private var songs: [JamSongSection] = []
  private var tiles: [String: JamTile] = [:]
  private var titles: [String: () -> Void] = [:]

  var snapshot: ListSnapshot {
    ListSnapshot(sections: sections, home: home, snapsToHome: snapsToHome, bottomPadding: bottomPadding,
                 swipes: swipes, fullSwipe: fullSwipe)
  }

  var hasWindowedRows: Bool { windowedItems != nil || songs.contains { $0.ids.count > 100 } }

  func visibleItems(_ ranges: [String: [Int]]) -> [String: ItemContent] {
    var result = items
    if let windowedItems { result.merge(windowedItems(ranges)) { _, row in row } }
    for group in songs {
      let window = group.ids.count <= 100 ? group.ids.indices : JamBrowseLayout.window(ranges[group.section], count: group.ids.count)
      for position in window { result[group.ids[position]] = group.row(position).item }
    }
    return result
  }

  private func song(_ id: String) -> JamSong? {
    for group in songs {
      if let position = group.ids.firstIndex(of: id) { return group.row(position) }
    }
    return nil
  }

  func entries(_ item: String, _ name: String) -> [MenuEntry] {
    tiles[item]?.entries ?? song(item)?.entries ?? menu(item, name)
  }

  func perform(_ type: String, _ item: String, _ id: String?, zoom: JamPageZoom? = nil) {
    switch type {
    case "pressIn": if let id { tiles[id]?.perform("pressIn") }
    case "open": if let id { tiles[id]?.perform("open", zoom: zoom) }
    case "action":
      if let title = titles[item] { title() } else { action(type, item, id) }
    default:
      let command = id ?? type
      if let tile = tiles[item] { tile.perform(command) }
      else if let row = song(item) { row.perform(command) }
      else { action(type, item, id) }
    }
  }

  mutating func addSection(_ id: String, items: [String] = [], header: String? = nil, slot: String? = nil,
                           kind: String? = nil, headerKind: String? = nil, inset: Double = 22,
                           insetTrailing: Double? = nil, separatorTrailing: Double? = nil,
                           reorder: Bool = false, moveGroup: String? = nil, clip: Bool = false, pin: PinSpec? = nil) {
    sections.append(SectionSpec(id: id, header: header, items: items, inset: inset, insetTrailing: insetTrailing,
                                separatorTrailing: separatorTrailing, reorder: reorder, clip: clip, pin: pin,
                                kind: kind, headerKind: headerKind, slot: slot, moveGroup: moveGroup))
  }

  mutating func addSongs(_ selection: JamSelection, source: JamListSource, section: String = "songs", slot: String? = nil,
                         indices: [Int]? = nil, ids: [String]? = nil, numbers: [Int]? = nil, albumCredit: String? = nil,
                         inset: Double = 8, insetTrailing: Double = 8, separatorTrailing: Double? = nil,
                         reorder: Bool = false, remove: ((Int) -> Void)? = nil,
                         extraActions: ((Int) -> [MenuEntry])? = nil, onExtraAction: ((Int, String) -> Void)? = nil,
                         mixed: Bool = false, onSelect: ((Int) -> Void)? = nil, queued: Bool = false) {
    let indices = indices ?? Array(selection.tracks.indices)
    let keys = ids ?? indices.map { "\(section)|\(selection.tracks[$0].id):\($0)" }
    let group = JamSongSection(source: source, selection: selection, section: section, indices: indices, ids: keys,
                               numbers: numbers, albumCredit: albumCredit, mixed: mixed, remove: remove,
                               extraActions: extraActions, onExtraAction: onExtraAction, onSelect: onSelect, queued: queued)
    songs.append(group)
    addSection(section, items: keys, slot: slot, kind: "song", inset: inset, insetTrailing: insetTrailing,
               separatorTrailing: separatorTrailing, reorder: reorder)
    swipes["last"] = SwipeSpec(id: "last", title: "Add to queue", icon: "text.line.last.and.arrowtriangle.forward",
                               tint: "#3D826D", destructive: nil)
    swipes["next"] = SwipeSpec(id: "next", title: "Play next", icon: "text.line.first.and.arrowtriangle.forward",
                               tint: "#8071D4", destructive: nil)
    if queued {
      swipes["end"] = SwipeSpec(id: "end", title: "Move to end", icon: "text.line.last.and.arrowtriangle.forward",
                                tint: "#3D826D", destructive: nil)
    }
    if remove != nil {
      swipes["remove"] = SwipeSpec(id: "remove", title: "Remove from playlist", icon: "trash", tint: nil, destructive: true)
    }
    fullSwipe = ["leading"]
  }

  /// Home and artist pages spread short lists into columns on iPad. Each
  /// column uses the regular song cells and points into the full selection.
  mutating func addShortSongs(_ selection: JamSelection, source: JamListSource, width: CGFloat,
                              slots: inout [String: AnyView], section: String = "songs", indices: [Int]? = nil,
                              entryIDs: [String]? = nil, separatorTrailing: Double? = nil) {
    let indices = indices ?? Array(selection.tracks.indices)
    let ranges = JamBrowseLayout.songColumns(width: width, count: indices.count, accessibility: source.type.isAccessibilitySize)
    guard ranges.count > 1 else {
      addSongs(selection, source: source, section: section, indices: indices, ids: entryIDs,
               separatorTrailing: separatorTrailing, queued: entryIDs != nil)
      return
    }
    let gap: CGFloat = 24
    let inset: CGFloat = 8
    let cellWidth = (width - inset * 2 - CGFloat(ranges.count - 1) * gap) / CGFloat(ranges.count)
    let category = UIContentSizeCategory(source.type)
    let scale = source.displayScale
    let columns = ranges.map { range in
      var column = JamListContent()
      column.bottomPadding = 0
      column.addSongs(selection, source: source, section: section, indices: Array(indices[range]),
                      ids: entryIDs.map { Array($0[range]) }, inset: 0, insetTrailing: 0, separatorTrailing: 16,
                      queued: entryIDs != nil)
      // Give the outer list an exact height on its first layout, including
      // titles long enough to wrap and the current Dynamic Type setting.
      let height = column.visibleItems([:]).values.reduce(CGFloat.zero) {
        $0 + SongRowLayout($1.song, width: cellWidth, category: category, scale: scale).height
      }
      return JamNativeList(content: column, fitsContent: true)
        .frame(width: cellWidth, height: ceil(height * scale) / scale)
    }
    let name = "\(section):columns"
    addSection(section, slot: name)
    slots[name] = AnyView(HStack(alignment: .top, spacing: gap) {
      ForEach(columns.indices, id: \.self) { columns[$0] }
    }.padding(.horizontal, inset))
  }

  mutating func addTitle(_ title: String, section: String, detail: String? = nil, top: Double = 0,
                         seeAll: (() -> Void)? = nil) {
    let id = "title|\(section)"
    titles[id] = seeAll
    let action = seeAll == nil ? nil : BrowseActionSpec(title: "See All", label: "See all, \(title)", icon: "chevron.right")
    let browse = BrowseContent(title: title, detail: detail, action: action, top: top)
    items[id] = ItemContent(kind: "browseTitle", browse: browse)
    addSection(section, items: [id], kind: "browseTitle")
  }

  mutating func addNote(_ note: String, section: String) {
    let id = "note|\(section)"
    items[id] = ItemContent(kind: "browseNote", browse: BrowseContent(detail: note))
    addSection(section, items: [id], kind: "browseNote", inset: 76, insetTrailing: 22)
  }

  mutating func addTiles(_ collections: [CatalogCollection], source: JamListSource, width: CGFloat,
                         section: String, slot: String? = nil, rail: Bool = false, showArtist: Bool = false,
                         excludingArtist: String? = nil) {
    let rows = collections.map { collection -> LibraryItem in
      switch collection {
      case .artist(let artist): .artist(artist, playedAt: nil, pinned: false)
      case .album(let album): .album(album, playedAt: nil, pinned: false)
      }
    }
    let type = source.type
    let grid = JamBrowseLayout.grid(width: width, wrap: type >= .xxxLarge, largest: type >= .accessibility3)
    let layout: JamTileLayout = rail ? .rail(JamBrowseLayout.rail(width: width, accessibility: type.isAccessibilitySize)) : .grid(grid)
    addCollections(rows, source: source, section: section, slot: slot, layout: layout, excludingArtist: excludingArtist, subtitle: { item in
      guard case .album(let album, _, _) = item else { return "" }
      if showArtist { return [album.year.map(String.init), album.artistCredit].compactMap { $0 }.joined(separator: " · ") }
      return releaseSubtitle(year: album.year, type: album.type)
    })
  }

  mutating func addCollections(_ collections: [LibraryItem], source: JamListSource, section: String,
                               slot: String? = nil, layout: JamTileLayout, canPin: Bool = false,
                               excludingArtist: String? = nil, onSelect: ((Int) -> Void)? = nil,
                               subtitle: (LibraryItem) -> String = { $0.jamByline }) {
    let side = layout.side
    var specs: [TileSpec] = []
    for (index, item) in collections.enumerated() {
      let id = "\(section)|\(item.id)"
      // Keep the first target if a result occurs twice in the same section.
      guard tiles[id] == nil else { continue }
      let tile = JamTile(source: source, item: item, canPin: canPin, excludingArtist: excludingArtist,
                         onSelect: onSelect.map { select in { select(index) } })
      tiles[id] = tile
      let detail = subtitle(item)
      var label = [item.jamTitle, detail].filter { !$0.isEmpty }.joined(separator: ", ")
      if item.pinned { label += ", Pinned" }
      let art = item.coverArt(api: source.client.artworkAPI, side: side, scale: source.displayScale)
      // As in native/browseList.plainTile, a circle already denotes an artist.
      // Keep the kind for pinned items, mixed search rows and VoiceOver.
      let plain = art.round == true && !item.pinned && detail == "Artist" && source.openedFromSearch == nil
      specs.append(TileSpec(id: id, title: item.jamTitle, subtitle: plain ? "" : detail, cover: art,
                            dim: item.jamDim, pinned: item.pinned, menu: tile.hasMenu, zoom: true,
                            label: label, menuLabel: "More options for \(item.jamTitle)"))
    }
    switch layout {
    case .rows:
      for spec in specs {
        items[spec.id] = ItemContent(kind: "collection", browse: BrowseContent(size: side, row: spec))
      }
      addSection(section, items: specs.map(\.id), slot: slot, kind: "collection")
    case .rail:
      let id = "rail|\(section)"
      items[id] = ItemContent(kind: "rail", browse: BrowseContent(tiles: specs, size: side))
      addSection(section, items: [id], slot: slot, kind: "rail", inset: 0)
    case .grid(let grid, let compact):
      var rows: [String] = []
      for start in stride(from: 0, to: specs.count, by: grid.columns) {
        let id = "tiles|\(section)|\(start)"
        let tiles = Array(specs[start...].prefix(grid.columns))
        // Unspecified top uses the normal row gap beneath the first shelf.
        let browse = BrowseContent(tiles: tiles, size: side, top: compact && start == 0 ? 4 : nil, compact: compact, gap: grid.gap)
        items[id] = ItemContent(kind: "tiles", browse: browse)
        rows.append(id)
      }
      addSection(section, items: rows, slot: slot, kind: "tiles")
    }
  }
}

enum JamTileLayout {
  case rows(CGFloat)
  case rail(CGFloat)
  case grid(JamBrowseLayout, compact: Bool = false)

  var side: CGFloat {
    switch self {
    case .grid(let layout, _): layout.side
    case .rail(let side), .rows(let side): side
    }
  }
}

extension LibraryItem {
  var jamDim: Bool {
    switch self {
    case .album(let album, _, _): album.availability == .none
    case .artist(let artist, _, _): artist.blocked
    default: false
    }
  }

  /// The same artwork model serves the 42-point result, grid and detail
  /// header. Only the requested image size differs.
  @MainActor func coverArt(api: JamAPI, side: CGFloat, scale: CGFloat) -> CoverArt {
    let radius = side < 72 ? 5.0 : 8.0
    let size = JamBrowseLayout.artworkSize(side, scale: scale)
    func covers(_ artworks: [Artwork], size: Int) -> [CoverSpec] {
      var seen = Set<String>()
      return artworks.filter { seen.insert($0.id).inserted }.prefix(4).map { CoverSpec(artwork: $0, size: size, api: api) }
    }
    switch self {
    case .album(let album, _, _):
      return CoverArt(covers: [api.cover(album.artwork, size: size)].compactMap { $0 }, radius: radius, icon: "music.note")
    case .artist(let artist, _, _):
      return CoverArt(covers: [api.cover(artist.image, size: size)].compactMap { $0 }, round: true, radius: radius, icon: "music.mic")
    case .liked:
      let tone = CollectionCovers.likedTone.hex
      return CoverArt(gradient: [tone, tone], symbol: "heart.fill", radius: radius)
    case .playlist(let playlist, _, _):
      let art = covers(playlist.artworks, size: JamBrowseLayout.artworkSize(side / 2, scale: scale))
      if art.isEmpty { return CoverArt(radius: radius, name: jamTitle, tone: CollectionCovers.blankTone.hex) }
      if art.count == 4 { return CoverArt(covers: art, radius: radius) }
      return CoverArt(covers: [api.cover(playlist.artworks.first, size: size)].compactMap { $0 }, radius: radius)
    case .mix(let mix, _, _):
      let art = covers(mix.artworks, size: JamBrowseLayout.artworkSize(MadeCoverLayout(size: side).tile, scale: scale))
      return CoverArt(covers: Array(art.prefix(CollectionCovers.madeCount)), radius: radius,
                      name: jamTitle, tone: JamCoverTone.hex(mix.artworks.first))
    }
  }
}

@MainActor
enum JamCoverTone {
  static let cache: NSCache<NSString, NSString> = {
    let cache = NSCache<NSString, NSString>()
    cache.countLimit = 128
    return cache
  }()

  static func hex(_ artwork: Artwork?) -> String {
    guard let artwork else { return CollectionCovers.blankTone.hex }
    let key = "\(artwork.color ?? "")|\(artwork.thumbhash ?? "")" as NSString
    if let value = cache.object(forKey: key) { return value as String }
    let tone = CollectionCovers.artTone(color: artwork.color, thumbhash: artwork.thumbhash).hex
    cache.setObject(tone as NSString, forKey: key)
    return tone
  }
}
