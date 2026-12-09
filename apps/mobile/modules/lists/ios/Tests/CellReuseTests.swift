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

  @available(iOS 26.0, *)
  func testHiddenTogglesWakeOnAncestorVisibilityAndReleaseOnRemoval() throws {
    let window = UIWindow(frame: frame)
    let parent = UIViewController()
    window.rootViewController = parent
    window.isHidden = false
    defer { window.isHidden = true }
    let pane = UIView(frame: frame)
    parent.view.addSubview(pane)
    pane.isHidden = true
    pane.alpha = 0
    let item = ItemContent(kind: "toggles", toggles: [ToggleSpec(id: "repeat", symbol: "repeat", label: "Repeat", active: false)])
    weak var removed: TogglesView?
    autoreleasepool {
      let header = TogglesView(frame: frame)
      removed = header
      pane.addSubview(header)
      header.configure(id: "modes", content: item, colors: colors)
      header.layoutIfNeeded()
      header.removeFromSuperview()
    }
    XCTAssertNil(removed)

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
      Mirror(reflecting: reused).children.compactMap { $0.value as? UIHostingController<GlassToggles> }.first
    }
    XCTAssertNil(host())
    pane.isHidden = false
    pane.layoutIfNeeded()
    XCTAssertNil(host())
    pane.alpha = 1
    pane.layoutIfNeeded()
    let glass = try XCTUnwrap(host())
    XCTAssertTrue(glass.view.superview === reused)
    XCTAssertTrue(glass.parent === parent)
    XCTAssertNil(glass.rootView.pressed)

    reused.removeFromSuperview()
    XCTAssertNil(glass.parent)
    XCTAssertNil(glass.view.superview)
    XCTAssertTrue(parent.children.isEmpty)
    pane.addSubview(reused)
    XCTAssertTrue(glass.parent === parent)
    XCTAssertTrue(glass.view.superview === reused)
    XCTAssertTrue(host() === glass)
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
}

private extension UIView {
  func descendants<T: UIView>(of type: T.Type) -> [T] {
    subviews.compactMap { $0 as? T } + subviews.flatMap { $0.descendants(of: type) }
  }
}
