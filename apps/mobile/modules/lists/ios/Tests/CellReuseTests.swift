import SDWebImage
import SquirmyAudioEngine
import SwiftUI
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
    let cell = SongRowCell(frame: frame)
    window.addSubview(cell)
    try configureSong(cell, state: "playing")
    let bars = try XCTUnwrap(cell.descendants(of: PlayingBarsLayerView.self).first)
    // Keep only a weak reference so the test can detect a link still retained by the run loop.
    func displayLink() -> CADisplayLink? {
      Mirror(reflecting: bars).children.compactMap { $0.value as? CADisplayLink }.first
    }
    weak var link = displayLink()
    XCTAssertNotNil(link)
    cell.setCovered(true)
    XCTAssertNil(link)
    cell.setCovered(false)
    link = displayLink()
    XCTAssertNotNil(link)
    try configureSong(cell)
    XCTAssertTrue(bars.isHidden)
    XCTAssertNil(link)

    try configureSong(cell, state: "playing")
    link = displayLink()
    XCTAssertNotNil(link)
    cell.prepareForReuse()
    XCTAssertNil(link)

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

  @available(iOS 26.0, *)
  func testHiddenTogglesWakeOnAncestorVisibilityAndReleaseOnRemoval() throws {
    let window = UIWindow(frame: frame)
    window.isHidden = false
    let pane = UIView(frame: frame)
    window.addSubview(pane)
    pane.alpha = 0
    let item = ItemContent(kind: "toggles", toggles: [ToggleSpec(id: "repeat", symbol: "repeat", label: "Repeat", active: false)])
    var header: TogglesView? = TogglesView(frame: frame)
    weak var weakHeader = header
    pane.addSubview(try XCTUnwrap(header))
    header?.configure(id: "modes", content: item, colors: colors)
    header?.layoutIfNeeded()
    header?.removeFromSuperview()
    header = nil
    XCTAssertNil(weakHeader)

    let reused = TogglesView(frame: frame)
    pane.addSubview(reused)
    reused.configure(id: "modes", content: item, colors: colors)
    reused.layoutIfNeeded()
    let hit = try XCTUnwrap(reused.subviews.compactMap { $0 as? UIControl }.first)
    hit.sendActions(for: .touchDown)
    reused.prepareForReuse()
    reused.configure(id: "modes", content: item, colors: colors)
    reused.layoutIfNeeded()
    func host() -> UIHostingController<GlassToggles>? {
      reused.subviews.compactMap { $0.next as? UIHostingController<GlassToggles> }.first
    }
    XCTAssertNil(host())
    pane.alpha = 1
    pane.layoutIfNeeded()
    let glass = try XCTUnwrap(host())
    XCTAssertNil(glass.rootView.pressed)
  }

  func testReusedQueueRowCancelsRemoveSpring() throws {
    let window = UIWindow(frame: frame)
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
    let image = try XCTUnwrap(UIImage(systemName: "record.circle"))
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
}

private extension UIView {
  func descendants<T: UIView>(of type: T.Type) -> [T] {
    subviews.compactMap { $0 as? T } + subviews.flatMap { $0.descendants(of: type) }
  }
}
