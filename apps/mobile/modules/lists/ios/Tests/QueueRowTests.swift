import UIKit
import XCTest
@testable import SquirmyLists

@MainActor
final class QueueRowTests: XCTestCase {
  private let categories: [UIContentSizeCategory] = [
    .extraSmall, .large, .extraExtraExtraLarge,
    .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
  ]

  private func item(_ title: String, _ detail: String?, heart: Bool = true) throws -> ItemContent {
    var fields: [String: Any] = ["kind": "queue", "title": title, "label": title]
    fields["detail"] = detail
    if heart { fields["heart"] = ["icon": "heart", "label": "Save", "selected": false] }
    return try JSONDecoder().decode(ItemContent.self, from: JSONSerialization.data(withJSONObject: fields))
  }

  private func window(_ category: UIContentSizeCategory) -> UIWindow {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1400, height: 1400))
    window.traitOverrides.preferredContentSizeCategory = category
    window.isHidden = false
    return window
  }

  func testRowsAreAsTallAsTheTextTheyDraw() throws {
    let songs = try [
      item("Honeydew", "Glass Orchard"),
      item("Corazón de Neón (feat. Solenne)", "Theodora Vance and the Midnight Cartography Society"),
      item("雨のあと、坂道で", "青い灯台"),
      item("Removed", nil, heart: false),
    ]
    for category in categories {
      let window = window(category)
      defer { window.isHidden = true }
      for width: CGFloat in [327, 346, 420] {
        for reorders in [false, true] {
          for song in songs {
            let height = ListMetrics.rowHeight(song, width: width, reorders: reorders, category: category)
            let cell = QueueRowCell(frame: CGRect(x: 0, y: 0, width: width, height: height))
            window.addSubview(cell)
            cell.configure(id: "row", content: song, colors: ListColors(ListTheme()), reorders: reorders, category: category)
            cell.layoutIfNeeded()
            let name = "\(song.title ?? "") at \(category.rawValue), \(width) pt, reorders: \(reorders)"
            for label in cell.descendants(of: UILabel.self) where !label.isHidden {
              let frame = label.convert(label.bounds, to: cell)
              XCTAssertGreaterThanOrEqual(frame.minY, 0, name)
              XCTAssertLessThanOrEqual(frame.maxY, height, name)
              if category.isAccessibilityCategory {
                let drawn = label.sizeThatFits(CGSize(width: label.bounds.width, height: .greatestFiniteMagnitude))
                XCTAssertGreaterThanOrEqual(label.bounds.height, drawn.height, name)
              }
            }
            cell.removeFromSuperview()
          }
        }
      }
    }
  }

  // MARK: The list's place

  /** A queue of 30 songs played and 30 to come, resting on its toggles. */
  private func queue(_ id: String, home: String = "modes") throws {
    let long = "Theodora Vance and the Midnight Cartography Society"
    var items: [String: Any] = ["modes": ["kind": "toggles"]]
    for index in 0..<30 {
      items["played\(index)"] = ["kind": "queue", "title": "Played \(index)", "detail": long]
      items["next\(index)"] = ["kind": "queue", "title": "Next \(index)", "detail": long]
    }
    let update = try JSONDecoder().decode(ItemsUpdate.self, from: JSONSerialization.data(withJSONObject: ["items": items]))
    let snapshot: [String: Any] = ["home": home, "sections": [
      ["id": "history", "items": (0..<30).map { "played\($0)" }],
      ["id": "modes", "items": [], "header": "modes", "headerKind": "toggles", "pin": ["limit": "none"]],
      ["id": "upNext", "items": (0..<30).map { "next\($0)" }, "reorder": true],
    ]]
    ListRegistry.shared.update(id, update)
    ListRegistry.shared.setSnapshot(id, try JSONDecoder().decode(ListSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot)))
  }

  private func list(_ id: String, in window: UIWindow, size: CGSize) -> (ListView, UICollectionView) {
    let list = ListView()
    list.listId = id
    window.addSubview(list)
    resize(list, to: size)
    return (list, list.subviews.compactMap { $0 as? UICollectionView }.first!)
  }

  private func resize(_ list: ListView, to size: CGSize) {
    list.frame = CGRect(origin: .zero, size: size)
    list.setNeedsLayout()
    list.layoutIfNeeded()
  }

  /** How far below the view's top a row or heading is laid out. */
  private func top(_ id: String, in collection: UICollectionView) throws -> CGFloat {
    let layout = try XCTUnwrap(collection.collectionViewLayout as? PinnedListLayout)
    return try XCTUnwrap(layout.frame(of: id)).minY - collection.contentOffset.y
  }

  func testListSlotTracksTheHeaderAndLeavesNoViewBehind() throws {
    let snapshot = try JSONDecoder().decode(ListSnapshot.self, from: Data("""
      {"sections":[{"id":"tracks","slot":"intro","items":["track"],"kind":"song"}]}
      """.utf8))
    let window = window(.large)
    defer { window.isHidden = true }
    for mode in ["list", "pinned"] {
      let id = UUID().uuidString
      let (list, collection) = list(id, in: window, size: CGSize(width: 390, height: 700))
      defer { list.removeFromSuperview(); ListRegistry.shared.release(id) }
      list.layoutMode = mode
      let header = ListSlotView(appContext: nil)
      header.name = "intro"
      header.frame = CGRect(x: 0, y: 0, width: 390, height: 60)
      list.mountChildComponentView(header, index: 0)
      ListRegistry.shared.setSnapshot(id, snapshot)
      for height: CGFloat in [60, 128, 44] {
        header.frame.size.height = height
        header.setNeedsLayout()
        header.layoutIfNeeded()
        list.layoutIfNeeded()
        collection.layoutIfNeeded()
        let row = try XCTUnwrap(collection.layoutAttributesForItem(at: IndexPath(item: 0, section: 0)))
        XCTAssertEqual(row.frame.minY, height, accuracy: 0.5, mode)
        XCTAssertEqual(header.superview?.frame.height, height)
        XCTAssertTrue(header.isDescendant(of: collection))
      }
      list.unmountChildComponentView(header, index: 0)
      XCTAssertNil(header.owner)
      XCTAssertNil(header.superview)
      XCTAssertEqual(list.slotHeight("intro"), 0)
      XCTAssertTrue(collection.descendants(of: ListSlotContainer.self).isEmpty)
    }
  }

  func testUnavailableSongsCanOmitTheMenuAndRegainItOnUpdate() throws {
    let id = UUID().uuidString
    let window = window(.large)
    defer { window.isHidden = true; ListRegistry.shared.release(id) }
    let snapshot = try JSONDecoder().decode(ListSnapshot.self, from: Data("""
      {"sections":[{"id":"album","items":["track"],"kind":"song"}]}
      """.utf8))
    let (list, collection) = list(id, in: window, size: CGSize(width: 390, height: 700))
    list.layoutMode = "list"
    ListRegistry.shared.setSnapshot(id, snapshot)
    let path = IndexPath(item: 0, section: 0)
    let song = try JSONDecoder().decode(SongContent.self, from: Data("""
      {"title":"Song","number":"1","unavailable":true,"label":"Unavailable","menuLabel":"Options"}
      """.utf8))
    for menu in [false, nil, false, true] as [Bool?] {
      let track = ItemContent(kind: "song", menu: menu, song: song)
      ListRegistry.shared.update(id, ItemsUpdate(items: ["track": track], removed: nil))
      list.layoutIfNeeded()
      collection.layoutIfNeeded()
      let cell = try XCTUnwrap(collection.cellForItem(at: path) as? SongRowCell)
      let button = try XCTUnwrap(cell.descendants(of: IconControl.self).first { $0.accessibilityLabel == "Options" })
      XCTAssertEqual(button.isHidden, menu == false)
      let point = CGPoint(x: cell.frame.midX, y: cell.frame.midY)
      let context = list.collectionView(collection, contextMenuConfigurationForItemsAt: [path], point: point)
      XCTAssertEqual(context == nil, menu == false)
    }
  }

  func testTheRegisteredListStillOwnsItsExpoEvents() throws {
    let list = ListView()
    // Expo's installEventDispatcher inspects the registered view's immediate children.
    let properties = Set(Mirror(reflecting: list).children.compactMap(\.label))
    for event in ["onAction", "onMove", "onMenuRequest", "onVisibleRange", "onRest"] {
      XCTAssertTrue(properties.contains(event), event)
    }
    var events: [[String: Any]] = []
    list.onAction.onEventSent = { events.append($0) }
    list.onMenuRequest.onEventSent = { events.append($0) }
    list.cellDidPlay("track")
    list.cell("track", requestMenu: "row", number: 17)
    list.cell("track", didSelect: "save")
    list.cell("track", didSwipe: "last")
    XCTAssertEqual(events.compactMap { $0["item"] as? String }, Array(repeating: "track", count: 4))
    XCTAssertEqual(events.compactMap { $0["type"] as? String }, ["play", "select", "swipe"])
    XCTAssertEqual(events.compactMap { $0["id"] as? String }, ["save", "last"])
    XCTAssertEqual(events.compactMap { $0["request"] as? Int }, [17])
  }

  func testAResizedListStaysOnHome() throws {
    for category in [UIContentSizeCategory.large, .accessibilityLarge] {
      let window = window(category)
      defer { window.isHidden = true }
      let id = "resize-home-\(category.rawValue)"
      try queue(id)
      let (list, collection) = list(id, in: window, size: CGSize(width: 420, height: 1100))
      XCTAssertGreaterThan(collection.contentOffset.y, 0)
      for size in [CGSize(width: 600, height: 700), CGSize(width: 340, height: 500), CGSize(width: 420, height: 1100)] {
        resize(list, to: size)
        XCTAssertEqual(try top("modes", in: collection), 0, accuracy: 0.5)
      }
      list.textStep = 2
      XCTAssertEqual(try top("modes", in: collection), 0, accuracy: 0.5)
      ListRegistry.shared.release(id)
    }
  }

  func testAResizedListKeepsTheRowItWasScrolledTo() throws {
    let window = window(.accessibilityLarge)
    defer { window.isHidden = true }
    try queue("resize-row")
    let (list, collection) = list("resize-row", in: window, size: CGSize(width: 420, height: 1100))
    let row = "next8"
    collection.contentOffset.y += try top(row, in: collection) - 10
    collection.layoutIfNeeded()
    for size in [CGSize(width: 600, height: 700), CGSize(width: 340, height: 500), CGSize(width: 420, height: 1100)] {
      resize(list, to: size)
      XCTAssertEqual(try top(row, in: collection), 10, accuracy: 0.5)
    }
    ListRegistry.shared.release("resize-row")
  }

  func testAListMadeAgainTakesItsPlace() throws {
    let window = window(.large)
    defer { window.isHidden = true }
    try queue("again")
    let (docked, scrolled) = list("again", in: window, size: CGSize(width: 420, height: 800))
    scrolled.contentOffset.y += try top("next8", in: scrolled) - 10
    scrolled.layoutIfNeeded()
    docked.removeFromSuperview()
    let (page, taken) = list("again", in: window, size: CGSize(width: 340, height: 500))
    XCTAssertEqual(try top("next8", in: taken), 10, accuracy: 0.5)

    // Back on the song playing, the next one opens there too.
    page.homeRequest = 1
    page.removeFromSuperview()
    let (_, home) = list("again", in: window, size: CGSize(width: 420, height: 800))
    XCTAssertEqual(try top("modes", in: home), 0, accuracy: 0.5)
    ListRegistry.shared.release("again")
  }
}
