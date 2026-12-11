import UIKit
import XCTest
@testable import SquirmyLists

/** The queue's sections as `queueListSnapshot` lays them out: Next in queue, Next from and Autoplay share a move group. */
final class ListMovesTests: XCTestCase {
  private func queue(manual: [String] = ["m:1"], upNext: [String] = ["q:1", "q:2"], autoplay: [String] = ["a:1", "a:2"],
                     autoplayReorders: Bool = true) -> [ListMoves.Section] {
    var sections = [
      ListMoves.Section(id: "history", items: ["h:1", "h:2"], group: nil, reorders: false),
      ListMoves.Section(id: "now", items: ["now"], group: nil, reorders: false),
      ListMoves.Section(id: "controls", items: [], group: nil, reorders: false),
    ]
    if !manual.isEmpty { sections.append(ListMoves.Section(id: "manual", items: manual, group: "upcoming", reorders: true)) }
    sections.append(ListMoves.Section(id: "upNext", items: upNext, group: "upcoming", reorders: true))
    sections.append(ListMoves.Section(id: "autoplay", items: autoplay, group: "upcoming", reorders: autoplayReorders))
    return sections
  }

  private func path(_ item: Int, _ section: Int) -> IndexPath { IndexPath(item: item, section: section) }

  // Sections: 0 history, 1 now, 2 controls, 3 manual, 4 upNext, 5 autoplay.

  func testARowMovesWithinItsSection() {
    let sections = queue(upNext: ["q:1", "q:2", "q:3"])
    XCTAssertEqual(ListMoves.target(original: path(0, 4), current: path(0, 4), proposed: path(2, 4), sections: sections), path(2, 4))
    // Past its section's end it stays at the end.
    XCTAssertEqual(ListMoves.target(original: path(0, 4), current: path(0, 4), proposed: path(9, 4), sections: sections), path(2, 4))
  }

  func testTheOneSongOfNextInQueueMovesIntoNextFrom() {
    let sections = queue()
    // Next from has two rows, so the carried row has three places there.
    XCTAssertEqual(ListMoves.target(original: path(0, 3), current: path(0, 3), proposed: path(0, 4), sections: sections), path(0, 4))
    XCTAssertEqual(ListMoves.target(original: path(0, 3), current: path(0, 3), proposed: path(2, 4), sections: sections), path(2, 4))
    XCTAssertEqual(ListMoves.target(original: path(0, 3), current: path(0, 3), proposed: path(5, 4), sections: sections), path(2, 4))
  }

  func testNextFromAndAutoplayMoveUpIntoNextInQueue() {
    let sections = queue()
    XCTAssertEqual(ListMoves.target(original: path(1, 4), current: path(1, 4), proposed: path(0, 3), sections: sections), path(0, 3))
    XCTAssertEqual(ListMoves.target(original: path(1, 4), current: path(1, 4), proposed: path(1, 3), sections: sections), path(1, 3))
    XCTAssertEqual(ListMoves.target(original: path(0, 5), current: path(0, 5), proposed: path(1, 3), sections: sections), path(1, 3))
    XCTAssertEqual(ListMoves.target(original: path(1, 5), current: path(1, 5), proposed: path(2, 4), sections: sections), path(2, 4))
  }

  func testNextInQueueTakesARowWhenItIsTheOnlySectionAbove() {
    // Next in queue empty (not shown): Next from is the top of what can be dropped into.
    let sections = queue(manual: [])
    // Sections: 3 upNext, 4 autoplay.
    XCTAssertEqual(ListMoves.target(original: path(0, 4), current: path(0, 4), proposed: path(0, 3), sections: sections), path(0, 3))
  }

  func testDropsNeverLandInTheHistoryTheSongPlayingOrTheToggles() {
    let sections = queue()
    for above in 0...2 {
      // Dragged up past Next in queue, the row stays at its top.
      XCTAssertEqual(ListMoves.target(original: path(1, 4), current: path(1, 4), proposed: path(0, above), sections: sections), path(0, 3))
      XCTAssertEqual(ListMoves.target(original: path(0, 5), current: path(0, 5), proposed: path(0, above), sections: sections), path(0, 3))
    }
  }

  func testAutoplayTakesNoRowsWhileItsSuggestionsAreHidden() {
    let sections = queue(autoplay: [], autoplayReorders: false)
    XCTAssertEqual(ListMoves.target(original: path(0, 4), current: path(0, 4), proposed: path(0, 5), sections: sections), path(1, 4))
  }

  func testSectionsWithoutAGroupKeepTheirRows() {
    let sections = [
      ListMoves.Section(id: "a", items: ["1", "2"], group: nil, reorders: true),
      ListMoves.Section(id: "b", items: ["3", "4"], group: nil, reorders: true),
    ]
    XCTAssertEqual(ListMoves.target(original: path(0, 0), current: path(0, 0), proposed: path(0, 1), sections: sections), path(1, 0))
    XCTAssertEqual(ListMoves.target(original: path(1, 1), current: path(1, 1), proposed: path(1, 0), sections: sections), path(0, 1))
  }

  func testACarriedRowIsLaidOutWhereItIs() {
    let sections = queue()
    let carried = ListMoves.carrying("m:1", to: path(1, 4), in: sections)
    XCTAssertEqual(carried[3].items, [])
    XCTAssertEqual(carried[4].items, ["q:1", "m:1", "q:2"])
    // Already there, it stays there.
    XCTAssertEqual(ListMoves.carrying("m:1", to: path(1, 4), in: carried), carried)
    // Carried back, Next from has its rows again.
    let back = ListMoves.carrying("m:1", to: path(0, 3), in: carried)
    XCTAssertEqual(back, sections)
  }

  func testWhereADropMovedARow() {
    let before: [(id: String, items: [String])] = [("manual", ["m:1"]), ("upNext", ["q:1", "q:2"]), ("autoplay", ["a:1"])]
    // Out of Next in queue, leaving it empty.
    XCTAssertEqual(ListMoves.moved(before: before, after: [("manual", []), ("upNext", ["q:1", "m:1", "q:2"]), ("autoplay", ["a:1"])]),
                   ListMoves.Move(item: "m:1", fromSection: "manual", toSection: "upNext", from: 0, to: 1, after: "q:1"))
    // From Next from up into Next in queue.
    XCTAssertEqual(ListMoves.moved(before: before, after: [("manual", ["q:2", "m:1"]), ("upNext", ["q:1"]), ("autoplay", ["a:1"])]),
                   ListMoves.Move(item: "q:2", fromSection: "upNext", toSection: "manual", from: 1, to: 0, after: nil))
    // From Autoplay into Next from.
    XCTAssertEqual(ListMoves.moved(before: before, after: [("manual", ["m:1"]), ("upNext", ["q:1", "q:2", "a:1"]), ("autoplay", [])]),
                   ListMoves.Move(item: "a:1", fromSection: "autoplay", toSection: "upNext", from: 0, to: 2, after: "q:2"))
    // Within Next from.
    XCTAssertEqual(ListMoves.moved(before: [("upNext", ["q:1", "q:2", "q:3"])], after: [("upNext", ["q:3", "q:1", "q:2"])]),
                   ListMoves.Move(item: "q:3", fromSection: "upNext", toSection: "upNext", from: 2, to: 0, after: nil))
    XCTAssertNil(ListMoves.moved(before: before, after: before))
  }

  func testTheNextSnapshotRenamesTheDroppedRow() {
    let current: Set<String> = ["m:1", "q:1", "q:2"]
    XCTAssertEqual(ListMoves.renamed("m:1", into: "upNext", current: current, next: [("upNext", ["q:1", "q:m1", "q:2"])]), "q:m1")
    // Not yet: the snapshot still has the row as it was.
    XCTAssertNil(ListMoves.renamed("m:1", into: "upNext", current: current, next: [("manual", ["m:1"]), ("upNext", ["q:1", "q:2"])]))
    // Two rows arrived: neither is surely the dropped one.
    XCTAssertNil(ListMoves.renamed("m:1", into: "upNext", current: current, next: [("upNext", ["q:1", "q:m1", "q:x", "q:2"])]))
  }

  func testARenamedRowAnimatesAsItself() {
    XCTAssertTrue(ListView.animatesChange(from: ["now", "m:1", "q:1"], to: ["now", "q:m1", "q:1"], renamed: ["q:m1": "m:1"]))
    XCTAssertFalse(ListView.animatesChange(from: ["now", "m:1", "q:1"], to: ["now", "q:m1", "q:1"]))
  }
}
