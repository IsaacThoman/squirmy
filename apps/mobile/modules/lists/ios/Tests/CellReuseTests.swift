import SDWebImage
import SquirmyAudioEngine
import UIKit
import XCTest
@testable import SquirmyLists

@MainActor
final class CellReuseTests: XCTestCase {
  private let colors = ListColors(ListTheme())
  private let frame = CGRect(x: 0, y: 0, width: 320, height: 56)

  private func configureSong(_ cell: SongRowCell, state: String? = nil) throws {
    var song = ["title": "Track", "label": "Play Track", "number": "1", "menuLabel": "Options"]
    song["state"] = state
    let data = try JSONSerialization.data(withJSONObject: ["kind": "song", "song": song])
    let item = try JSONDecoder().decode(ItemContent.self, from: data)
    cell.configure(id: "track", content: item, colors: colors, reorders: true, category: .large,
                   covered: false, separatorTrailing: 0, swipes: [])
  }

  func testSongStopsItsDisplayLinkAndSpinner() throws {
    try XCTSkipIf(UIAccessibility.isReduceMotionEnabled, "Playing bars are stationary with Reduce Motion.")
    let window = UIWindow(frame: frame)
    window.isHidden = false
    defer { window.isHidden = true }
    let cell = SongRowCell(frame: frame)
    window.addSubview(cell)
    func checkRelease(_ stop: () throws -> Void) throws {
      weak var released: CADisplayLink?
      try autoreleasepool {
        try configureSong(cell, state: "playing")
        let bars = try XCTUnwrap(cell.descendants(of: PlayingBarsLayerView.self).first)
        func displayLink() -> CADisplayLink? {
          Mirror(reflecting: bars).children.compactMap { $0.value as? CADisplayLink }.first
        }
        released = displayLink()
        XCTAssertNotNil(released)
        try stop()
        XCTAssertNil(displayLink())
      }
      XCTAssertNil(released)
    }
    try checkRelease { cell.setCovered(true) }
    try checkRelease { try configureSong(cell) }
    try checkRelease { cell.prepareForReuse() }

    try configureSong(cell, state: "loading")
    let spinner = try XCTUnwrap(cell.descendants(of: UIActivityIndicatorView.self).first)
    XCTAssertTrue(spinner.isAnimating)
    cell.prepareForReuse()
    XCTAssertFalse(spinner.isAnimating)
  }

  func testEditingLimitsOnlyTheContentReadingOrder() throws {
    let cell = SongRowCell(frame: frame)
    try configureSong(cell)
    var state = cell.configurationState
    state.isEditing = true
    cell.updateConfiguration(using: state)
    let labels = (cell.contentView.accessibilityElements as? [UIView])?.compactMap(\.accessibilityLabel)
    XCTAssertEqual(labels, ["Play Track"])
    XCTAssertFalse(cell.accessories.isEmpty)

    state.isEditing = false
    cell.updateConfiguration(using: state)
    XCTAssertEqual((cell.contentView.accessibilityElements as? [UIView])?.compactMap(\.accessibilityLabel), ["Play Track", "Options"])
  }

  func testTogglesAreFlatCapsulesThatToggle() throws {
    final class Listener: NSObject, ListHeaderDelegate {
      var toggled: [String] = []
      func header(_ id: String, didToggle toggle: String) { toggled.append(toggle) }
      func header(_ id: String, didAct action: String) {}
    }
    let header = TogglesView(frame: frame)
    let listener = Listener()
    header.delegate = listener
    let item = ItemContent(kind: "toggles", toggles: [
      ToggleSpec(id: "shuffle", symbol: "shuffle", label: "Shuffle", active: true),
      ToggleSpec(id: "repeat", symbol: "repeat", label: "Repeat", active: false),
    ])
    header.configure(id: "modes", content: item, colors: colors)
    header.layoutIfNeeded()
    let toggles = header.subviews.compactMap { $0 as? CapsuleToggle }
    XCTAssertEqual(toggles.count, 2)
    XCTAssertTrue(toggles[0].accessibilityTraits.contains(.selected))
    XCTAssertFalse(toggles[1].accessibilityTraits.contains(.selected))
    // No glass hosted in the row: the toggles are drawn on the page.
    XCTAssertTrue(header.descendants(of: UIVisualEffectView.self).isEmpty)
    toggles[1].sendActions(for: .touchUpInside)
    XCTAssertEqual(listener.toggled, ["repeat"])
  }

  func testNowPlayingRowShowsNothingUntilHandedOver() throws {
    let cell = NowPlayingCell(frame: CGRect(x: 0, y: 0, width: 320, height: 70))
    let item = try JSONDecoder().decode(ItemContent.self, from: JSONSerialization.data(withJSONObject: [
      "kind": "nowPlaying", "title": "Track", "detail": "Artist", "label": "Track, Artist", "menu": true, "menuLabel": "Song options",
      "heart": ["icon": "heart", "label": "Like", "selected": false],
    ]))
    cell.configure(id: "now", content: item, colors: colors, category: .large)
    cell.handedOver = false
    XCTAssertTrue(cell.contentView.isHidden)
    XCTAssertEqual((cell.accessibilityElements ?? []).count, 0)
    cell.handedOver = true
    XCTAssertFalse(cell.contentView.isHidden)
    XCTAssertFalse((cell.accessibilityElements ?? []).isEmpty)
  }

  func testReusedQueueRowCancelsRemoveSpring() throws {
    let window = UIWindow(frame: frame)
    window.isHidden = false
    defer { window.isHidden = true }
    let cell = QueueRowCell(frame: frame)
    window.addSubview(cell)
    cell.configure(id: "first", content: ItemContent(kind: "queue", removable: true), colors: colors, reorders: false, category: .large)
    cell.layoutIfNeeded()
    let remove = try XCTUnwrap(cell.subviews.compactMap { $0 as? UIButton }.first)
    remove.sendActions(for: .primaryActionTriggered)
    let row = try XCTUnwrap(cell.contentView.subviews.first)
    XCTAssertLessThan(row.transform.tx, 0)
    cell.prepareForReuse()
    XCTAssertEqual(row.transform, .identity)
    XCTAssertTrue(remove.isHidden)
    XCTAssertTrue((row.layer.animationKeys() ?? []).isEmpty)
    XCTAssertTrue((remove.layer.animationKeys() ?? []).isEmpty)

    remove.sendActions(for: .primaryActionTriggered)
    cell.close(animated: true)
    XCTAssertEqual(row.transform, .identity)
    cell.configure(id: "next", content: nil, colors: colors, reorders: false, category: .large)
    XCTAssertTrue((row.layer.animationKeys() ?? []).isEmpty)
    XCTAssertTrue((remove.layer.animationKeys() ?? []).isEmpty)
  }

  func testEmptyCollectionAndUnusedTilesReleaseTheirArtwork() throws {
    let key = UUID().uuidString
    let size = CGSize(width: 2, height: 2)
    let image = UIGraphicsImageRenderer(size: size).image { context in
      context.fill(CGRect(origin: .zero, size: size))
    }
    SDImageCache.shared.storeImage(toMemory: image, forKey: key)
    defer { SDImageCache.shared.removeImageFromMemory(forKey: key) }
    let spec = CoverSpec(uri: key, key: key, thumbhash: nil)
    let tile = TileSpec(id: "a", title: "Album", subtitle: "Artist", cover: CoverArt(covers: [spec]), menu: true)
    let row = CollectionRowCell(frame: frame)
    let item = ItemContent(kind: "collection", browse: BrowseContent(row: tile))
    row.configure(id: "a", content: item, colors: colors, category: .large)
    func showsImage(_ view: UIView) -> Bool { view.descendants(of: UIImageView.self).contains { $0.image === image } }
    XCTAssertTrue(showsImage(row))
    row.configure(id: "b", content: nil, colors: colors, category: .large)
    XCTAssertTrue(row.contentView.isHidden)
    XCTAssertFalse(showsImage(row))
    row.configure(id: "a", content: item, colors: colors, category: .large)
    XCTAssertFalse(row.contentView.isHidden)
    XCTAssertTrue(showsImage(row))
    let builtIn = TileSpec(id: "liked", title: "Liked Songs", subtitle: "", cover: CoverArt(gradient: ["#888888", "#444444"]))
    row.configure(id: "liked", content: ItemContent(kind: "collection", browse: BrowseContent(row: builtIn)), colors: colors, category: .large)
    XCTAssertFalse(showsImage(row))

    let tiles = TileRowCell(frame: frame)
    for cover in [tile.cover, CoverArt(covers: Array(repeating: spec, count: 4)), CoverArt(covers: [spec], name: "Mix")] {
      let extra = TileSpec(id: "extra", title: "Mix", subtitle: "", cover: cover)
      let grid = ItemContent(kind: "tiles", browse: BrowseContent(tiles: [tile, extra], size: 50))
      tiles.configure(id: "grid", content: grid, colors: colors, category: .large)
      let hidden = try XCTUnwrap(tiles.cover(of: "extra"))
      XCTAssertTrue(showsImage(hidden))
      tiles.configure(id: "grid", content: ItemContent(kind: "tiles", browse: BrowseContent(tiles: [tile], size: 50)), colors: colors, category: .large)
      XCTAssertFalse(showsImage(hidden))
      XCTAssertTrue(showsImage(try XCTUnwrap(tiles.cover(of: "a"))))
    }
  }

  func testDownloadedSongRowWrappingInvalidatesStaleHeightOutsideEditing() throws {
    // Pick a title that fits on 1 line at the cell's width without a download mark, then wraps to
    // 2 lines once the download mark reduces `titleRoom`.
    let rowWidth: CGFloat = 320
    let title = "Shibuya Midnight (東京の雨)"
    let baseSong = try JSONDecoder().decode(ItemContent.self, from: JSONSerialization.data(withJSONObject: [
      "kind": "song",
      "song": ["title": title, "detail": "Kuroi Ame", "label": "Play \(title)", "cover": ["uri": "https://example.invalid/c.jpg"], "menuLabel": "Options"],
    ]))
    let downloadedSong = try JSONDecoder().decode(ItemContent.self, from: JSONSerialization.data(withJSONObject: [
      "kind": "song",
      "song": [
        "title": title, "detail": "Kuroi Ame", "label": "Play \(title)", "cover": ["uri": "https://example.invalid/c.jpg"], "menuLabel": "Options",
        "mark": ["symbol": "arrow.down.circle.fill", "tone": "accent"],
      ],
    ]))
    let beforeHeight = SongRowLayout(baseSong.song, width: rowWidth, category: .large, scale: 3).height
    let afterHeight = SongRowLayout(downloadedSong.song, width: rowWidth, category: .large, scale: 3).height
    // Confirm the downloaded mark actually changes the measured height at a width where it wraps.
    // Find a width right at the 1-line/2-line boundary so the test is independent of simulator font metrics.
    var boundaryWidth = rowWidth
    for candidate in stride(from: CGFloat(240), through: CGFloat(420), by: 2) {
      let h1 = SongRowLayout(baseSong.song, width: candidate, category: .large, scale: 3).height
      let h2 = SongRowLayout(downloadedSong.song, width: candidate, category: .large, scale: 3).height
      if h2 > h1 + 0.5 {
        boundaryWidth = candidate
        break
      }
    }
    let oneLine = SongRowLayout(baseSong.song, width: boundaryWidth, category: .large, scale: 3).height
    let twoLines = SongRowLayout(downloadedSong.song, width: boundaryWidth, category: .large, scale: 3).height
    XCTAssertGreaterThan(twoLines, oneLine + 0.5, "Expected download mark to wrap title (\(beforeHeight) -> \(afterHeight))")

    let cell = SongRowCell(frame: CGRect(x: 0, y: 0, width: boundaryWidth, height: oneLine))
    cell.configure(id: "track", content: baseSong, colors: colors, reorders: false, category: .large,
                   covered: false, separatorTrailing: 0, swipes: [])
    cell.layoutIfNeeded()
    let attrsBefore = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
    attrsBefore.size = CGSize(width: boundaryWidth, height: oneLine)
    XCTAssertEqual(cell.preferredLayoutAttributesFitting(attrsBefore).size.height, oneLine, accuracy: 0.5)

    // Update content in place to the downloaded state while cell still has its stale 1-line bounds.
    cell.configure(id: "track", content: downloadedSong, colors: colors, reorders: false, category: .large,
                   covered: false, separatorTrailing: 0, swipes: [])
    cell.layoutIfNeeded()
    let attrsAfter = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
    attrsAfter.size = CGSize(width: boundaryWidth, height: oneLine)
    XCTAssertEqual(cell.preferredLayoutAttributesFitting(attrsAfter).size.height, twoLines, accuracy: 0.5)
  }
}

private extension UIView {
  func descendants<T: UIView>(of type: T.Type) -> [T] {
    subviews.compactMap { $0 as? T } + subviews.flatMap { $0.descendants(of: type) }
  }
}
