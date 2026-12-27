import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Guest queue interactions")
struct JamQueueWindowTests {
  private func snapshot() -> JamSnapshot {
    func entries(_ list: String, _ count: Int) -> [QueueEntry] {
      (0..<count).map { QueueEntry(id: "\(list):\($0)", trackId: "same", durationMs: 20_000) }
    }
    let history = entries("h", 200)
    return JamSnapshot(version: 1, queueVersion: 1, serverTime: 0, hostName: "Host", members: [],
                       deviceName: "Room", volume: 1, state: SessionState(autoplay: true),
                       queue: SessionQueue(manual: entries("m", 10), queue: entries("q", 500), history: history,
                                           autoplayQueue: entries("a", 20), playedInCycle: Array(history.suffix(30))))
  }

  private func window(_ live: JamSnapshot, _ ranges: [String: [Int]], ahead: Int = 75) -> [String: Range<Int>] {
    var result: [String: Range<Int>] = [:]
    JamQueueWindow(live).forEach(near: ranges, ahead: ahead) { result[$0.id] = $1 }
    return result
  }

  @Test("first open straddles the current song and spills across headings without repeating history")
  func home() {
    let live = snapshot()
    #expect(window(live, [:]) == ["history": 125..<170, "previous": 0..<30, "manual": 0..<10, "queue": 0..<66])
    #expect(window(live, ["now": [0, 24]], ahead: 25) == ["previous": 5..<30, "manual": 0..<10, "queue": 0..<16])
    #expect(window(live, ["manual": [0, 24]], ahead: 25) == ["previous": 5..<30, "manual": 0..<10, "queue": 0..<25])
  }

  @Test("a fling prepares only nearby rows, including a peer section before the first row appears")
  func fling() {
    var live = snapshot()
    #expect(window(live, ["queue": [300, 324]]) == ["queue": 225..<400])
    #expect(window(live, ["queue": [300, 324]], ahead: 25) == ["queue": 275..<350])
    #expect(window(live, ["queue": [475, 499]], ahead: 25) == ["queue": 450..<500, "autoplayQueue": 0..<20])
    live.state.autoplay = false
    live.queue?.queue.removeLast(40)
    #expect(window(live, ["queue": [475, 499], "autoplayQueue": [0, 24]], ahead: 25) == ["queue": 434..<460])
    live.queue = nil
    #expect(window(live, ["queue": [475, 499]]).isEmpty)
  }

  @Test("an action captured before a cross-list move cannot affect the row in its new section")
  func identity() throws {
    var live = snapshot()
    let entry = try #require(live.queue?.queue.first)
    let old = UpcomingList.queue.itemID(entry)
    let moved = UpcomingList.manual.itemID(entry)
    #expect(UpcomingList.queue.entryID(old) == entry.id)
    #expect(UpcomingList.queue.entryID(moved) == nil)
    #expect(live.displayedUpcoming(old)?.entry == entry)
    #expect(live.displayedUpcoming(moved) == nil)
    live.queue?.queue.removeFirst()
    live.queue?.manual.insert(entry, at: 0)
    #expect(live.displayedUpcoming(old) == nil)
    #expect(live.displayedUpcoming(moved)?.entry == entry)
    let autoplay = try #require(live.queue?.autoplayQueue.first)
    live.state.autoplay = false
    #expect(live.displayedUpcoming(UpcomingList.autoplayQueue.itemID(autoplay)) == nil)
  }

  @Test("a predicted change updates cached section IDs even before the host advances the version")
  func predicted() throws {
    var live = snapshot()
    let cache = JamQueueWindow.Cache()
    let first = cache.window(live)
    let previous = try #require(first.sections.first { $0.id == "previous" }?.items.first)
    #expect(JamQueueWindow.Behind.entry(previous, in: live)?.entry.id == "h:170")
    live.state.positionMs = 2_000
    #expect(cache.window(live).sections.map(\.items) == first.sections.map(\.items))
    live.queue?.manual.swapAt(0, 1)
    let moved = cache.window(live)
    #expect(moved.sections.first { $0.id == "manual" }?.items.first == "m:m:1")
    live.state.autoplay = false
    #expect(!cache.window(live).sections.contains { $0.id == "autoplayQueue" })
  }

  @Test("a stale drop never treats a deleted or moved neighbour as the start of the destination")
  func drop() {
    var live = snapshot()
    func target(_ after: String?) -> JamQueueDestination? {
      live.queueDrop("m:m:0", from: "manual", into: "queue", after: after)?.target
    }
    #expect(target(nil) == .init(list: .queue, index: 0))
    #expect(target("q:q:0") == .init(list: .queue, index: 1))
    #expect(target("m:m:1") == nil)
    #expect(target("q:gone") == nil)
    live.queue?.queue.removeFirst()
    #expect(target("q:q:0") == nil)
    #expect(target("q:q:1") == .init(list: .queue, index: 1))
    live.queue?.manual.removeFirst()
    #expect(target(nil) == nil)
  }

  @Test("Move to end remains available for an unloaded manual row, Add to queue needs a playable summary")
  func swipe() throws {
    let live = snapshot()
    let queue = try #require(live.queue)
    let first = try #require(live.displayedUpcoming(UpcomingList.manual.itemID(queue.manual[0])))
    let last = try #require(live.displayedUpcoming(UpcomingList.manual.itemID(queue.manual[9])))
    let next = try #require(live.displayedUpcoming(UpcomingList.queue.itemID(queue.queue[0])))
    var song = TrackSummary(id: "same", title: "Song", artistCredit: "Artist")
    #expect(first.leadingSwipe(nil) == "end")
    #expect(last.leadingSwipe(song) == nil)
    #expect(next.leadingSwipe(nil) == nil)
    #expect(next.leadingSwipe(song) == "last")
    song.blocked = true
    #expect(first.leadingSwipe(song) == "end")
    #expect(next.leadingSwipe(song) == nil)
  }
}
