import SDWebImage
import SquirmyAudioEngine
import UIKit
import XCTest
@testable import SquirmyLists

@MainActor
final class CellReuseTests: XCTestCase {
  private let colors = ListColors(ListTheme())
  private let frame = CGRect(x: 0, y: 0, width: 320, height: 56)

  private func configureSong(_ cell: SongRowCell, state: String? = nil, leading: [SwipeSpec] = []) throws {
    var song: [String: Any] = ["title": "Track", "label": "Play Track", "number": "1", "menuLabel": "Options"]
    song["state"] = state
    song["leading"] = leading.map(\.id)
    let data = try JSONSerialization.data(withJSONObject: ["kind": "song", "song": song])
    let item = try JSONDecoder().decode(ItemContent.self, from: data)
    cell.configure(id: "track", content: item, colors: colors, reorders: true, category: .large,
                   covered: false, separatorTrailing: 0, swipes: leading)
  }

  func testBackSwipeYieldsOnlyWhileTheSongCanBeQueued() throws {
    let cell = SongRowCell(frame: frame)
    try configureSong(cell, leading: [queue])
    XCTAssertTrue(cell.responds(to: NSSelectorFromString("squirmyHasLeadingSwipe")))
    XCTAssertTrue(cell.squirmyHasLeadingSwipe)

    var state = cell.configurationState
    state.isEditing = true
    cell.updateConfiguration(using: state)
    XCTAssertFalse(cell.squirmyHasLeadingSwipe)
    state.isEditing = false
    cell.updateConfiguration(using: state)
    XCTAssertTrue(cell.squirmyHasLeadingSwipe)

    cell.prepareForReuse()
    XCTAssertFalse(cell.squirmyHasLeadingSwipe)
    try configureSong(cell)
    XCTAssertFalse(cell.squirmyHasLeadingSwipe)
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

  /**
   * The queue's song playing sets its title and artist where Now Playing's compact header (React
   * Native) does, so neither moves when the player hands the song over: each line as tall as React
   * Native measures it (the font's line height, up to a whole pixel), 1 pt apart
   * (`compactTrackArtist`'s `marginTop`), the pair centred on the 54 pt artwork on whole pixels.
   */
  func testNowPlayingLinesSitWhereTheCompactHeaderSetsThem() throws {
    // The default size on a 3x screen, as measured from the compact header: the title 14⅓ pt down, the artist 35⅔.
    let standard = ListMetrics.nowText(category: .large, status: false, scale: 3)
    XCTAssertEqual(standard.titleY, 43.0 / 3, accuracy: 0.001)
    XCTAssertEqual(standard.detailY, 107.0 / 3, accuracy: 0.001)
    XCTAssertEqual(standard.rowHeight, 54)

    let categories: [UIContentSizeCategory] = [
      .extraSmall, .large, .extraLarge, .extraExtraExtraLarge, .accessibilityMedium, .accessibilityExtraExtraExtraLarge,
    ]
    for scale: CGFloat in [2, 3] {
      for category in categories {
        for status in [false, true] {
          let fontScale = ListMetrics.fontScale(category)
          let title = UIFont.systemFont(ofSize: 17 * min(fontScale, 1.3), weight: .semibold).lineHeight
          let detail = UIFont.systemFont(ofSize: 15 * min(fontScale, 1.6), weight: status ? .semibold : .regular).lineHeight
          let titleBox = ceil(title * scale) / scale
          let detailBox = ceil(detail * scale) / scale
          let text = titleBox + 1 + detailBox
          let row = max(54, text)
          let top = 7 + ((row - text) / 2 * scale).rounded(.toNearestOrAwayFromZero) / scale
          let layout = ListMetrics.nowText(category: category, status: status, scale: scale)
          let at = "\(category.rawValue) @\(scale)x status: \(status)"
          XCTAssertEqual(layout.titleY, top, accuracy: 0.0001, at)
          XCTAssertEqual(layout.titleHeight, titleBox, accuracy: 0.0001, at)
          XCTAssertEqual(layout.detailY - (layout.titleY + layout.titleHeight), 1, accuracy: 0.0001, at)
          XCTAssertEqual(layout.detailHeight, detailBox, accuracy: 0.0001, at)
          XCTAssertEqual(layout.rowHeight, row, accuracy: 0.0001, at)
          for y in [layout.titleY, layout.detailY] {
            XCTAssertEqual((y * scale).rounded(), y * scale, accuracy: 0.0001, "\(at) off the pixel grid")
          }
          let item = try JSONDecoder().decode(ItemContent.self, from: JSONSerialization.data(withJSONObject:
            status ? ["kind": "nowPlaying", "status": "Removed"] : ["kind": "nowPlaying"]))
          XCTAssertEqual(ListMetrics.nowHeight(item, category: category, scale: scale), 7 + row + 9, accuracy: 0.0001, at)
        }
      }
    }
  }

  func testNowPlayingCellLaysItsLinesAndButtonsOutAsTheCompactHeader() throws {
    let item = try JSONDecoder().decode(ItemContent.self, from: JSONSerialization.data(withJSONObject: [
      "kind": "nowPlaying", "title": "Track", "detail": "Artist", "label": "Track, Artist", "menu": true, "menuLabel": "Song options",
      "heart": ["icon": "heart", "label": "Like", "selected": false],
    ]))
    // Detached views can ignore a scale override. Use the window's actual
    // pixel grid for the cell and both symbols on iPad and iPhone.
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 100))
    let scale = window.traitCollection.displayScale
    XCTAssertGreaterThan(scale, 0)
    let height = ListMetrics.nowHeight(item, category: .large, scale: scale)
    let cell = NowPlayingCell(frame: CGRect(x: 0, y: 0, width: 390, height: height))
    window.addSubview(cell)
    cell.configure(id: "now", content: item, colors: colors, category: .large)
    cell.layoutIfNeeded()
    let labels = cell.contentView.subviews.compactMap { $0 as? UILabel }
    XCTAssertEqual(labels.map(\.text), ["Track", "Artist"])
    let expected = ListMetrics.nowText(category: .large, status: false, scale: scale)
    XCTAssertEqual(labels[0].frame.minY, expected.titleY, accuracy: 0.0001)
    XCTAssertEqual(labels[1].frame.minY, expected.detailY, accuracy: 0.0001)
    XCTAssertEqual(labels[1].frame.minY - labels[0].frame.maxY, 1, accuracy: 0.0001)
    // Both lines start beside the artwork, 24 + 54 + 12 pt in, as `compactMetadata`'s margin.
    XCTAssertEqual(labels.map(\.frame.minX), [90, 90])
    // The heart and ⋯, 44 pt square and 5 pt apart, centred on the artwork, 24 pt from the edge.
    let buttons = cell.contentView.subviews.compactMap { $0 as? SymbolButton }.filter { !$0.isHidden }.sorted { $0.frame.minX < $1.frame.minX }
    XCTAssertEqual(buttons.map(\.frame), [CGRect(x: 273, y: 12, width: 44, height: 44), CGRect(x: 322, y: 12, width: 44, height: 44)])
    // Each symbol centred on whole pixels with halves rounded right and down, as SwiftUI's 44 pt frame centres the compact header's.
    for button in buttons {
      button.layoutIfNeeded()
      let image = try XCTUnwrap(button.imageView)
      let size = try XCTUnwrap(image.image?.size)
      XCTAssertEqual(image.frame.minX, ((44 - size.width) / 2 * scale).rounded(.toNearestOrAwayFromZero) / scale, accuracy: 0.0001)
      XCTAssertEqual(image.frame.minY, ((44 - size.height) / 2 * scale).rounded(.toNearestOrAwayFromZero) / scale, accuracy: 0.0001)
      XCTAssertEqual(image.frame.size, size)
    }
  }

  private let remove = SwipeSpec(id: "remove", title: "Remove from queue", icon: "trash", tint: nil, destructive: true)
  private let queue = SwipeSpec(id: "last", title: "Add to queue", icon: "text.line.last.and.arrowtriangle.forward", tint: "#3D826D", destructive: nil)

  func testQueueAndHistoryKeepTheHeartInsideTheContentBesideTheSong() throws {
    let heart = HeartSpec(icon: "heart", label: "Like", selected: false, tone: nil)
    let item = ItemContent(kind: "queue", title: "A long title that fills the whole row", heart: heart)
    let cell = QueueRowCell(frame: frame)
    for reorders in [true, false] {
      cell.configure(id: "song", content: item, colors: colors, reorders: reorders, category: .large)
      cell.layoutIfNeeded()
      let button = try XCTUnwrap(cell.contentView.descendants(of: IconControl.self).first)
      let song = try XCTUnwrap(cell.contentView.descendants(of: PressArea.self).first)
      XCTAssertEqual(button.frame.size, CGSize(width: 44, height: 44))
      XCTAssertEqual(button.frame.minX, song.frame.maxX)
      // Leave the phone's 10 pt gap beside a reorder handle, and no gap in history.
      XCTAssertEqual(cell.contentView.bounds.width - button.frame.maxX, reorders ? 10 : 0)
    }
  }

  func testAReadOnlyHeartStillShowsItsStateAndCanBeReusedForAnEditableLibrary() throws {
    let queue = QueueRowCell(frame: frame)
    let playing = NowPlayingCell(frame: frame)
    let song = SongRowCell(frame: frame)
    for disabled in [true, false] {
      // Older phone snapshots omit the optional flag, including after a view-only row was shown.
      var spec: [String: Any] = ["icon": "heart.fill", "label": "Saved", "selected": true]
      if disabled { spec["disabled"] = true }
      let data = try JSONSerialization.data(withJSONObject: ["title": "Song", "label": "Play", "heart": spec])
      let track = try JSONDecoder().decode(SongContent.self, from: data)
      let heart = try XCTUnwrap(track.heart)
      queue.configure(id: "a", content: ItemContent(kind: "queue", heart: heart), colors: colors, reorders: true, category: .large)
      playing.configure(id: "b", content: ItemContent(kind: "nowPlaying", heart: heart), colors: colors, category: .large)
      song.configure(id: "c", content: ItemContent(kind: "song", song: track), colors: colors, reorders: false,
                     category: .large, covered: false, separatorTrailing: 0, swipes: [])
      for cell in [queue, playing, song] as [UICollectionViewCell] {
        cell.layoutIfNeeded()
        let control = try XCTUnwrap(cell.contentView.descendants(of: UIControl.self).first { $0.accessibilityLabel == "Saved" })
        XCTAssertFalse(control.isHidden)
        XCTAssertTrue(control.accessibilityTraits.contains(.selected))
        XCTAssertEqual(control.accessibilityTraits.contains(.notEnabled), disabled)
        XCTAssertEqual(control.isEnabled, !disabled)
        if let icon = control as? IconControl {
          var taps = 0
          icon.onTap = { taps += 1 }
          XCTAssertEqual(icon.accessibilityActivate(), !disabled)
          XCTAssertEqual(taps, disabled ? 0 : 1)
        }
      }
    }
  }

  func testSearchCollectionMatchesSongTypeAndSeparator() throws {
    let row = TileSpec(id: "album", title: "Night Drive", subtitle: "Album · Artist", cover: CoverArt(radius: 5), menu: true)
    let height = BrowseMetrics.rowHeight(row, size: 42, width: frame.width, category: .large)
    XCTAssertEqual(height, SongRowLayout.minHeight)
    let cell = CollectionRowCell(frame: frame)
    let item = ItemContent(kind: "collection", browse: BrowseContent(size: 42, row: row))
    cell.configure(id: "album", content: item, colors: colors, category: .large)
    cell.layoutIfNeeded()
    let labels = cell.contentView.descendants(of: UILabel.self)
    let title = try XCTUnwrap(labels.first { $0.text == row.title })
    let subtitle = try XCTUnwrap(labels.first { $0.text == row.subtitle })
    XCTAssertEqual(title.attributedText?.attribute(.font, at: 0, effectiveRange: nil) as? UIFont, SongRowLayout.titleFont(.large))
    XCTAssertEqual(subtitle.attributedText?.attribute(.font, at: 0, effectiveRange: nil) as? UIFont, SongRowLayout.detailFont(.large))
    let divider = try XCTUnwrap(cell.contentView.subviews.first { $0.backgroundColor == colors.stroke })
    XCTAssertEqual(divider.frame.minX, title.frame.minX)
    XCTAssertEqual(divider.frame.height, SongRowLayout.separatorHeight)
    XCTAssertEqual(divider.frame.maxY, height)
  }

  func testInlineSeeAllKeepsThePlainHeadingHeightAndFullTouchTarget() throws {
    let plain = BrowseContent(title: "Most Played", top: 26)
    var linked = plain
    linked.action = BrowseActionSpec(title: "See All", label: "See all, Most Played", icon: "chevron.right")
    for category: UIContentSizeCategory in [.extraSmall, .large, .extraExtraExtraLarge] {
      let height = BrowseMetrics.sectionHeight(linked, width: 358, category: category)
      XCTAssertEqual(height, BrowseMetrics.sectionHeight(plain, width: 358, category: category))
      let cell = BrowseTitleCell(frame: CGRect(x: 0, y: 0, width: 358, height: height))
      cell.configure(id: "heading", content: ItemContent(kind: "browseTitle", browse: linked), colors: colors, category: category)
      cell.layoutIfNeeded()
      let action = try XCTUnwrap(cell.contentView.descendants(of: BrowsePressControl.self).first)
      XCTAssertGreaterThanOrEqual(action.bounds.width, 44)
      XCTAssertEqual(action.bounds.height, 44)
      XCTAssertTrue(cell.contentView.bounds.contains(action.frame))
      let title = try XCTUnwrap(cell.contentView.subviews.first { $0.accessibilityTraits.contains(.header) })
      XCTAssertEqual(title.frame.minY, 26, accuracy: 0.001)
      XCTAssertFalse(title.frame.intersects(action.frame))
    }
  }

  func testReusedQueueRowCancelsRemoveSpring() throws {
    let window = UIWindow(frame: frame)
    window.isHidden = false
    defer { window.isHidden = true }
    let cell = QueueRowCell(frame: frame)
    window.addSubview(cell)
    cell.configure(id: "first", content: ItemContent(kind: "queue"), colors: colors, reorders: false, category: .large, trailing: [remove])
    cell.layoutIfNeeded()
    let pill = try XCTUnwrap(cell.subviews.compactMap { $0 as? SwipePill }.first { $0.spec == remove })
    pill.sendActions(for: .touchUpInside)
    let row = try XCTUnwrap(cell.contentView.subviews.first)
    XCTAssertLessThan(row.transform.tx, 0)
    cell.prepareForReuse()
    XCTAssertEqual(row.transform, .identity)
    XCTAssertTrue(pill.isHidden)
    XCTAssertTrue((row.layer.animationKeys() ?? []).isEmpty)
    XCTAssertTrue((pill.layer.animationKeys() ?? []).isEmpty)

    pill.sendActions(for: .touchUpInside)
    cell.close(animated: true)
    XCTAssertEqual(row.transform, .identity)
    cell.configure(id: "next", content: nil, colors: colors, reorders: false, category: .large)
    XCTAssertTrue((row.layer.animationKeys() ?? []).isEmpty)
    XCTAssertTrue((pill.layer.animationKeys() ?? []).isEmpty)
    let symbol = try XCTUnwrap(pill.subviews.compactMap { $0 as? UIImageView }.first)
    XCTAssertEqual(pill.symbolAlignment, .center)
    XCTAssertEqual(symbol.transform, .identity)
    XCTAssertTrue((symbol.layer.animationKeys() ?? []).isEmpty)
  }

  func testQueueRowSwipePillAnimatesSymbolAcrossFullSwipeAndResetsOnReuse() throws {
    XCTAssertEqual(SwipePill.symbolCenterX(for: .center, width: 200), 100, accuracy: 0.001)
    XCTAssertEqual(SwipePill.symbolCenterX(for: .left, width: 200), QueueRowCell.pillMinimum / 2, accuracy: 0.001)
    XCTAssertEqual(SwipePill.symbolCenterX(for: .right, width: 200), 200 - QueueRowCell.pillMinimum / 2, accuracy: 0.001)

    let window = UIWindow(frame: frame)
    window.isHidden = false
    defer { window.isHidden = true }
    let cell = QueueRowCell(frame: frame)
    window.addSubview(cell)
    cell.configure(id: "a:1", content: ItemContent(kind: "queue", title: "Song", label: "Song"), colors: colors, reorders: false, category: .large,
                   leading: [queue], trailing: [remove], fullSwipe: ["leading", "trailing"])
    cell.layoutIfNeeded()
    let pills = cell.subviews.compactMap { $0 as? SwipePill }
    let leading = try XCTUnwrap(pills.first { $0.spec == queue })
    let trailing = try XCTUnwrap(pills.first { $0.spec == remove })
    let leadingSymbol = try XCTUnwrap(leading.subviews.compactMap { $0 as? UIImageView }.first)
    let trailingSymbol = try XCTUnwrap(trailing.subviews.compactMap { $0 as? UIImageView }.first)

    let threshold = frame.width * QueueRowCell.fullSwipe
    let reduceMotion = UIAccessibility.isReduceMotionEnabled

    // Trailing: unarmed -> armed -> ongoing drag -> unarmed.
    cell.updateSwipe(offset: -(threshold - 10))
    trailing.layoutIfNeeded()
    XCTAssertEqual(trailing.symbolAlignment, .center)
    XCTAssertEqual(trailingSymbol.center.x, SwipePill.symbolCenterX(for: .center, width: trailing.bounds.width), accuracy: 1)
    XCTAssertTrue((trailingSymbol.layer.animationKeys() ?? []).isEmpty)

    cell.updateSwipe(offset: -(threshold + 10))
    XCTAssertEqual(trailing.symbolAlignment, .left)
    XCTAssertEqual(trailingSymbol.center.x, SwipePill.symbolCenterX(for: .left, width: trailing.bounds.width), accuracy: 1)
    if !reduceMotion {
      XCTAssertFalse((trailingSymbol.layer.animationKeys() ?? []).isEmpty)
    }

    // Continuing to drag while sliding must not strip the in-flight slide animation.
    cell.updateSwipe(offset: -(threshold + 24))
    trailing.layoutIfNeeded()
    XCTAssertEqual(trailing.symbolAlignment, .left)
    XCTAssertEqual(trailingSymbol.center.x, SwipePill.symbolCenterX(for: .left, width: trailing.bounds.width), accuracy: 1)
    if !reduceMotion {
      XCTAssertFalse((trailingSymbol.layer.animationKeys() ?? []).isEmpty)
    }

    // Pulling back across the threshold animates back to center.
    cell.updateSwipe(offset: -(threshold - 12))
    XCTAssertEqual(trailing.symbolAlignment, .center)
    XCTAssertEqual(trailingSymbol.center.x, SwipePill.symbolCenterX(for: .center, width: trailing.bounds.width), accuracy: 1)
    if !reduceMotion {
      XCTAssertFalse((trailingSymbol.layer.animationKeys() ?? []).isEmpty)
    }

    // Leading: unarmed -> armed -> ongoing drag (where the right anchor tracks the growing width) -> reuse reset.
    cell.updateSwipe(offset: threshold - 10)
    leading.layoutIfNeeded()
    XCTAssertEqual(leading.symbolAlignment, .center)
    XCTAssertEqual(leadingSymbol.center.x, SwipePill.symbolCenterX(for: .center, width: leading.bounds.width), accuracy: 1)

    cell.updateSwipe(offset: threshold + 10)
    XCTAssertEqual(leading.symbolAlignment, .right)
    XCTAssertEqual(leadingSymbol.center.x, SwipePill.symbolCenterX(for: .right, width: leading.bounds.width), accuracy: 1)
    if !reduceMotion {
      XCTAssertFalse((leadingSymbol.layer.animationKeys() ?? []).isEmpty)
    }

    let previousLeadingWidth = leading.bounds.width
    cell.updateSwipe(offset: threshold + 30)
    leading.layoutIfNeeded()
    XCTAssertGreaterThan(leading.bounds.width, previousLeadingWidth)
    XCTAssertEqual(leadingSymbol.center.x, SwipePill.symbolCenterX(for: .right, width: leading.bounds.width), accuracy: 1)
    if !reduceMotion {
      XCTAssertFalse((leadingSymbol.layer.animationKeys() ?? []).isEmpty)
    }

    // Cell reuse clears any in-flight symbol slide, resets transform and returns alignment to center.
    cell.prepareForReuse()
    XCTAssertEqual(leading.symbolAlignment, .center)
    XCTAssertEqual(trailing.symbolAlignment, .center)
    XCTAssertEqual(leadingSymbol.transform, .identity)
    XCTAssertEqual(trailingSymbol.transform, .identity)
    XCTAssertTrue((leadingSymbol.layer.animationKeys() ?? []).isEmpty)
    XCTAssertTrue((trailingSymbol.layer.animationKeys() ?? []).isEmpty)
  }

  func testQueueRowSwipesEachWayToItsPill() throws {
    final class Listener: NSObject, ListCellDelegate {
      var swiped: [String] = []
      func cellDidPlay(_ id: String) {}
      func cell(_ id: String, didSelect entry: String) {}
      func cell(_ id: String, requestMenu menu: String, number: Int) {}
      func cellDidHeart(_ id: String) {}
      func cellDidStatusAction(_ id: String) {}
      func cell(_ id: String, reordering: Bool) {}
      func cellDidContinue(_ id: String) {}
      func cell(_ id: String, didSwipe action: String) { swiped.append("\(id) \(action)") }
    }
    let window = UIWindow(frame: frame)
    window.isHidden = false
    defer { window.isHidden = true }
    let cell = QueueRowCell(frame: frame)
    let listener = Listener()
    cell.delegate = listener
    window.addSubview(cell)
    let content = ItemContent(kind: "queue", title: "Song", label: "Song", actions: [AccessibilityActionSpec(id: "queue:remove", title: "Remove from queue")])
    cell.configure(id: "a:1", content: content, colors: colors, reorders: false, category: .large, leading: [queue], trailing: [remove],
                   fullSwipe: ["leading", "trailing"])
    cell.layoutIfNeeded()
    let pills = cell.subviews.compactMap { $0 as? SwipePill }
    let leading = try XCTUnwrap(pills.first { $0.spec == queue })
    let trailing = try XCTUnwrap(pills.first { $0.spec == remove })
    // Closed, neither shows; each is a capsule of its tint, the destructive one the system's red.
    XCTAssertTrue(leading.isHidden && trailing.isHidden)
    XCTAssertEqual(leading.backgroundColor, UIColor(hex: "#3D826D"))
    XCTAssertEqual(trailing.backgroundColor, .systemRed)
    // VoiceOver: the row's own Remove from queue, then Add to queue, which only a swipe offers.
    let song = try XCTUnwrap(cell.contentView.descendants(of: PressArea.self).first)
    XCTAssertEqual(song.accessibilityCustomActions?.map(\.name), ["Remove from queue", "Add to queue"])

    // Add to queue runs and the row comes back to where it was.
    leading.sendActions(for: .touchUpInside)
    XCTAssertEqual(listener.swiped, ["a:1 last"])
    XCTAssertEqual(cell.swipeOffset, 0)
    // Remove carries the row away across the whole width.
    trailing.sendActions(for: .touchUpInside)
    XCTAssertEqual(listener.swiped, ["a:1 last", "a:1 remove"])
    XCTAssertLessThanOrEqual(cell.swipeOffset, -frame.width)
    cell.layoutIfNeeded()
    XCTAssertEqual(trailing.layer.cornerRadius, min(trailing.bounds.width, trailing.bounds.height) / 2, accuracy: 0.001)
    XCTAssertGreaterThan(trailing.bounds.width, frame.width - QueueRowCell.pillGap * 2 - 1)
  }

  func testQueueRowSwipeGeometryAndRelease() {
    // Only towards an edge with an action, or back towards closed.
    XCTAssertTrue(QueueRowCell.swipeBegins(velocityX: 300, offset: 0, leading: true, trailing: false))
    XCTAssertFalse(QueueRowCell.swipeBegins(velocityX: -300, offset: 0, leading: true, trailing: false))
    XCTAssertTrue(QueueRowCell.swipeBegins(velocityX: -300, offset: 40, leading: true, trailing: false))
    XCTAssertEqual(QueueRowCell.swipeTravel(start: 0, translation: -80, leading: true, trailing: false), -12)
    XCTAssertEqual(QueueRowCell.swipeTravel(start: 0, translation: 80, leading: true, trailing: false), 80)
    // The pill fills the room the swipe opens, less a gap each side, inset from the row's top and bottom.
    let open = QueueRowCell.revealWidth
    let trailing = QueueRowCell.pillFrames(offset: -open, start: 0, end: 320, height: 44, top: 6)
    XCTAssertNil(trailing.leading)
    XCTAssertEqual(trailing.trailing, CGRect(x: 320 - QueueRowCell.pillGap - QueueRowCell.pillMinimum, y: 6, width: QueueRowCell.pillMinimum, height: 44))
    let leading = QueueRowCell.pillFrames(offset: open, start: 0, end: 320, height: 44, top: 6)
    XCTAssertEqual(leading.leading, CGRect(x: QueueRowCell.pillGap, y: 6, width: QueueRowCell.pillMinimum, height: 44))
    let closed = QueueRowCell.pillFrames(offset: 0, start: 0, end: 320, height: 44, top: 6)
    XCTAssertNil(closed.leading)
    XCTAssertNil(closed.trailing)
    // Let go: a full swipe or a fast fling from open runs it; half open stays open; a fling back closes.
    XCTAssertEqual(QueueRowCell.swipeEnd(offset: -200, velocity: 0, pastFull: true), .commit)
    XCTAssertEqual(QueueRowCell.swipeEnd(offset: open + 10, velocity: 2000, pastFull: false), .commit)
    XCTAssertEqual(QueueRowCell.swipeEnd(offset: -open * 0.6, velocity: 0, pastFull: false), .open)
    XCTAssertEqual(QueueRowCell.swipeEnd(offset: -open * 0.6, velocity: 800, pastFull: false), .close)
    XCTAssertEqual(QueueRowCell.swipeEnd(offset: 10, velocity: 0, pastFull: false), .close)
  }

  func testOnlyRowsTakenAwayOrPutBackAnimate() {
    XCTAssertTrue(ListView.animatesChange(from: ["a", "b", "c"], to: ["a", "c"]))
    XCTAssertTrue(ListView.animatesChange(from: ["a", "c"], to: ["a", "b", "c"]))
    XCTAssertFalse(ListView.animatesChange(from: ["a", "b"], to: ["a", "b"]))
    // A song ending moves a row into the history: one in, one out.
    XCTAssertFalse(ListView.animatesChange(from: ["a", "b", "c"], to: ["z", "b", "c"]))
    // A move is the list's own drag.
    XCTAssertFalse(ListView.animatesChange(from: ["a", "b", "c"], to: ["b", "a", "c"]))
    XCTAssertFalse(ListView.animatesChange(from: (0..<300).map(String.init), to: []))
  }

  func testRowsInViewStayPutWhenASongJoinsTheQueueAboveThem() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 300))
    let list = ListView()
    list.frame = window.bounds
    window.addSubview(list)
    list.layoutIfNeeded()
    let collection = try XCTUnwrap(list.subviews.compactMap { $0 as? UICollectionView }.first)
    func snapshot(_ next: [String]) throws -> ListSnapshot {
      let more = (0..<30).map { "\"m\($0)\"" }.joined(separator: ",")
      let ids = next.map { "\"\($0)\"" }.joined(separator: ",")
      return try JSONDecoder().decode(ListSnapshot.self, from: Data("""
        {"sections":[{"id":"history","items":["h0","h1"]},{"id":"now","items":["now"]},
        {"id":"next","items":[\(ids)]},{"id":"more","items":[\(more)]}],"home":"now"}
        """.utf8))
    }
    func top(_ item: Int) throws -> CGFloat {
      let frame = try XCTUnwrap(collection.collectionViewLayout.layoutAttributesForItem(at: IndexPath(item: item, section: 3))).frame
      return frame.minY - collection.contentOffset.y
    }
    list.apply(snapshot: try snapshot(["q0"]))
    collection.layoutIfNeeded()
    let m10 = try XCTUnwrap(collection.collectionViewLayout.layoutAttributesForItem(at: IndexPath(item: 10, section: 3))).frame
    collection.setContentOffset(CGPoint(x: 0, y: m10.minY - 20), animated: false)
    collection.layoutIfNeeded()
    XCTAssertEqual(try top(10), 20, accuracy: 0.5)

    // Add to queue from Autoplay: Next in queue, above the view, gains the song; the view stays.
    list.apply(snapshot: try snapshot(["q0", "q1"]))
    XCTAssertEqual(try top(10), 20, accuracy: 0.5)
    // And the song is taken back out (Undo).
    list.apply(snapshot: try snapshot(["q0"]))
    XCTAssertEqual(try top(10), 20, accuracy: 0.5)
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

  func testSongRowEditingBlocksTapAndUpdatesAccessibilityTraits() throws {
    final class Listener: NSObject, ListCellDelegate {
      var played: [String] = []
      func cellDidPlay(_ id: String) { played.append(id) }
      func cell(_ id: String, didSelect entry: String) {}
      func cell(_ id: String, requestMenu menu: String, number: Int) {}
      func cellDidHeart(_ id: String) {}
      func cellDidStatusAction(_ id: String) {}
      func cell(_ id: String, reordering: Bool) {}
      func cellDidContinue(_ id: String) {}
      func cell(_ id: String, didSwipe action: String) {}
    }
    let cell = SongRowCell(frame: frame)
    let listener = Listener()
    cell.delegate = listener
    try configureSong(cell)
    let songArea = try XCTUnwrap((cell.contentView.accessibilityElements as? [UIView])?.first)
    let tap = try XCTUnwrap(songArea.gestureRecognizers?.compactMap { $0 as? UITapGestureRecognizer }.first)
    XCTAssertTrue(songArea.accessibilityTraits.contains(.button))
    XCTAssertTrue(tap.isEnabled)
    cell.tapped()
    XCTAssertEqual(listener.played, ["track"])

    // Entering playlist reorder mode disables taps and removes the .button trait.
    var state = cell.configurationState
    state.isEditing = true
    cell.updateConfiguration(using: state)
    XCTAssertFalse(songArea.accessibilityTraits.contains(.button))
    XCTAssertFalse(tap.isEnabled)
    cell.tapped()
    XCTAssertEqual(listener.played, ["track"])

    // Leaving editing restores the .button trait and tap playback.
    state.isEditing = false
    cell.updateConfiguration(using: state)
    XCTAssertTrue(songArea.accessibilityTraits.contains(.button))
    XCTAssertTrue(tap.isEnabled)
    cell.tapped()
    XCTAssertEqual(listener.played, ["track", "track"])

    // An unavailable song omits the .button trait while still forwarding taps (for Search album navigation).
    let unavailableData = try JSONSerialization.data(withJSONObject: [
      "kind": "song",
      "song": ["title": "Track", "label": "Track, Unavailable", "number": "1", "unavailable": true],
    ])
    let unavailable = try JSONDecoder().decode(ItemContent.self, from: unavailableData)
    cell.configure(id: "missing", content: unavailable, colors: colors, reorders: false, category: .large,
                   covered: false, separatorTrailing: 0, swipes: [])
    XCTAssertFalse(songArea.accessibilityTraits.contains(.button))
    XCTAssertTrue(tap.isEnabled)
    cell.tapped()
    XCTAssertEqual(listener.played, ["track", "track", "missing"])
  }

  func testSongRowReleasesCoverBitmapWhenReusedAsNumberedRow() throws {
    let key = UUID().uuidString
    let size = CGSize(width: 2, height: 2)
    let image = UIGraphicsImageRenderer(size: size).image { $0.fill(CGRect(origin: .zero, size: size)) }
    SDImageCache.shared.storeImage(toMemory: image, forKey: key)
    defer { SDImageCache.shared.removeImageFromMemory(forKey: key) }

    let coverData = try JSONSerialization.data(withJSONObject: [
      "kind": "song",
      "song": ["title": "Cover Track", "label": "Play Cover Track", "cover": ["uri": key, "key": key]],
    ])
    let coverItem = try JSONDecoder().decode(ItemContent.self, from: coverData)
    let cell = SongRowCell(frame: frame)
    cell.configure(id: "cover", content: coverItem, colors: colors, reorders: false, category: .large,
                   covered: false, separatorTrailing: 0, swipes: [])
    func holdsImage() -> Bool { cell.descendants(of: UIImageView.self).contains { $0.image === image } }
    XCTAssertTrue(holdsImage())

    try configureSong(cell)
    XCTAssertFalse(holdsImage())
  }

  func testQueueRowDestructiveSwipeResetsWhenDetachedFromWindow() throws {
    let window = UIWindow(frame: frame)
    window.isHidden = false
    defer { window.isHidden = true }
    let cell = QueueRowCell(frame: frame)
    window.addSubview(cell)
    cell.configure(id: "first", content: ItemContent(kind: "queue"), colors: colors, reorders: false, category: .large, trailing: [remove])
    cell.layoutIfNeeded()
    let pill = try XCTUnwrap(cell.subviews.compactMap { $0 as? SwipePill }.first { $0.spec == remove })
    let row = try XCTUnwrap(cell.contentView.subviews.first)
    pill.sendActions(for: .touchUpInside)
    XCTAssertLessThan(cell.swipeOffset, 0)

    // Collapsing Now Playing detaches the cell from its window: swipe state must reset cleanly.
    cell.removeFromSuperview()
    XCTAssertEqual(cell.swipeOffset, 0)
    XCTAssertEqual(row.transform, .identity)
    XCTAssertTrue(pill.isHidden)

    // Even if a destructive swipe commits while detached, the 1.2s rollback timer still resets it.
    pill.sendActions(for: .touchUpInside)
    XCTAssertLessThan(cell.swipeOffset, 0)
    let rolledBack = expectation(description: "detached swipe rollback")
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.35) { rolledBack.fulfill() }
    wait(for: [rolledBack], timeout: 2.0)
    XCTAssertEqual(cell.swipeOffset, 0)
    XCTAssertEqual(row.transform, .identity)
    XCTAssertTrue(pill.isHidden)
  }

  func testCollectionTitlesUsesThemeTextColor() throws {
    var theme = ListTheme()
    theme.text = "#123456"
    let customColors = ListColors(theme)
    let tile = TileSpec(id: "album", title: "Midnight", subtitle: "Artist", cover: CoverArt(radius: 8))
    let view = TileView(frame: CGRect(x: 0, y: 0, width: 140, height: 190))
    view.configure(tile, size: 140, item: "row", colors: customColors, category: .large)
    let titleLabel = try XCTUnwrap(view.descendants(of: UILabel.self).first { $0.text == "Midnight" })
    let color = try XCTUnwrap(titleLabel.attributedText?.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor)
    XCTAssertEqual(color, customColors.text)
  }

  func testRailCellClampsHorizontalOffsetWhenItemsShrinkOrCellWidens() throws {
    final class RailDelegate: BrowseCellDelegate {
      var railOffsets: [String: CGFloat] = [:]
      func browseOpen(_ tile: String, in item: String) {}
      func browseRequestMenu(_ tile: String, number: Int) {}
      func browse(_ tile: String, didSelect entry: String) {}
      func browseAction(_ item: String) {}
    }
    let delegate = RailDelegate()
    let tiles = (0..<12).map { TileSpec(id: "t\($0)", title: "Album \($0)", subtitle: "Artist", cover: CoverArt(radius: 8)) }
    let cell = RailCell(frame: CGRect(x: 0, y: 0, width: 320, height: 220))
    cell.delegate = delegate
    cell.configure(id: "rail:1", content: ItemContent(kind: "rail", browse: BrowseContent(tiles: tiles, size: 130)), colors: colors, category: .large)
    cell.layoutIfNeeded()
    let rail = try XCTUnwrap(cell.contentView.subviews.compactMap { $0 as? UICollectionView }.first)
    rail.layoutIfNeeded()
    let maxInitial = max(0, rail.contentSize.width - rail.bounds.width)
    XCTAssertGreaterThan(maxInitial, 500)
    rail.contentOffset = CGPoint(x: maxInitial, y: 0)

    // Shrinking the rail to 2 tiles clamps contentOffset back into valid bounds.
    cell.configure(id: "rail:1", content: ItemContent(kind: "rail", browse: BrowseContent(tiles: Array(tiles.prefix(2)), size: 130)), colors: colors, category: .large)
    rail.layoutIfNeeded()
    let maxShrunk = max(0, rail.contentSize.width - rail.bounds.width)
    XCTAssertLessThanOrEqual(rail.contentOffset.x, maxShrunk + 0.5)
    XCTAssertGreaterThanOrEqual(rail.contentOffset.x, 0)

    // Widening the cell (iPad window resize) also clamps a saved offset.
    cell.configure(id: "rail:1", content: ItemContent(kind: "rail", browse: BrowseContent(tiles: tiles, size: 130)), colors: colors, category: .large)
    rail.layoutIfNeeded()
    rail.contentOffset = CGPoint(x: max(0, rail.contentSize.width - rail.bounds.width), y: 0)
    cell.frame = CGRect(x: 0, y: 0, width: 900, height: 220)
    cell.layoutIfNeeded()
    rail.layoutIfNeeded()
    let maxWider = max(0, rail.contentSize.width - rail.bounds.width)
    XCTAssertLessThanOrEqual(rail.contentOffset.x, maxWider + 0.5)
  }
}

extension UIView {
  func descendants<T: UIView>(of type: T.Type) -> [T] {
    subviews.compactMap { $0 as? T } + subviews.flatMap { $0.descendants(of: type) }
  }
}
