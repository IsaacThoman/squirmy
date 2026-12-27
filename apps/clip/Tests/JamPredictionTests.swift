import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Showing a guest’s edits before the host confirms them")
struct JamPredictionTests {
  @Test("the active speaker’s format survives a pause and clears on an optimistic skip")
  func formatFollowsEntry() {
    var live = room()
    live.streamFormat = JamStreamFormat(label: "AAC 256kbps", accessibilityLabel: "AAC, 256 kilobits per second")
    #expect(predict(live, [.pause]).live.streamFormat == live.streamFormat)
    #expect(predict(live, [.next]).live.streamFormat == nil)
  }

  private func entry(_ id: String, _ state: QueueEntryState = .ready) -> QueueEntry {
    QueueEntry(id: id, trackId: id, durationMs: 60_000, state: state)
  }

  private func room(_ change: (inout SessionState) -> Void = { _ in }, device: String? = "Room", queue: SessionQueue? = nil) -> JamSnapshot {
    var state = SessionState(current: entry("now"), playing: true, positionMs: 1000, anchorAt: 0)
    change(&state)
    return JamSnapshot(version: 1, queueVersion: 1, serverTime: 0, hostName: "Host", members: [], deviceName: device,
                       volume: 0.5, state: state, queue: queue ?? SessionQueue(queue: [entry("b"), entry("c")]))
  }

  private func predict(_ live: JamSnapshot, _ edits: [SessionCommand], at now: Double = 0) -> JamPrediction {
    let pending = edits.enumerated().map { index, command in
      JamPending(command: JamCommand(commandId: "edit-\(index)", command: .session(command)), now: now)
    }
    return JamPrediction(live, pending: pending, participant: "guest")
  }

  @Test("new entries get the ids the server will give them, so confirming them moves no row")
  func ids() {
    // printf 'guest:edit-0' | shasum -a 256
    let scoped = "7cd6328dc90cbab93fac8c86deec8b3df4ff5ed42d69ccb21594efb97a26e242"
    #expect(JamPrediction.scoped("edit-0", participant: "guest") == scoped)
    let after = predict(room(), [.enqueue(tracks: [.init(trackId: "x", durationMs: 1), .init(trackId: "y", durationMs: 1)], placement: .next)]).live
    #expect(after.queue?.manual.map(\.id) == [scoped + ".0", scoped + ".1"])
    #expect(after.queue?.manual.allSatisfy { $0.addedBy == "guest" } == true)
  }

  @Test("skips and steps back run through the lists, and a tap keeps the time it was made")
  func transport() {
    let twice = predict(room(), [.next, .next], at: 5000).live
    #expect(twice.state.current?.id == "c" && twice.queue?.queue.isEmpty == true)
    #expect(twice.queue?.history.map(\.id) == ["now", "b"] && twice.state.anchorAt == 5000)
    let back = predict(room(), [.next, .previous(restart: false)]).live
    #expect(back.state.current?.id == "now" && back.queue?.queue.map(\.id) == ["b", "c"])
    #expect(predict(room(), [.pause], at: 4000).live.state.positionMs == 5000)
    #expect(predict(room(), [.pause, .play()]).live.state.playing)
    let row = predict(room(), [.playQueueEntry(entryId: "c")]).live
    #expect(row.state.current?.id == "c" && row.queue?.playedInCycle.map(\.id) == ["now", "b"])
  }

  @Test("what depends on songs from before the session waits for the server instead of guessing")
  func withheld() {
    // With nothing heard together before this song, Previous restarts it for a guest.
    let previous = predict(room(), [.previous(), .next])
    #expect(previous.certain && previous.live.state.current?.id == "b")
    #expect(predict(room(), [.previous()], at: 9000).live.state.positionMs == 0)
    // The next cycle may start with an earlier song.
    let around = predict(room({ $0.repeat = .all }, queue: SessionQueue(autoplayQueue: [entry("s")])), [.next])
    #expect(!around.certain && around.live.state.current?.id == "now")
    // Shuffle brings back songs skipped before the session too.
    let shuffled = predict(room(), [.setShuffle(true, seed: 1), .next])
    #expect(shuffled.live.state.shuffle && shuffled.live.queue?.queue.map(\.id) == ["b", "c"])
    #expect(shuffled.live.state.current?.id == "now")
    #expect(predict(room(), [.setShuffle(false, seed: 1), .next]).live.state.current?.id == "b")
    // Starting something else makes everything known again.
    let fresh = predict(room(), [.undo(commandId: "z"), .playTracks(tracks: ["x", "y"].map { .init(trackId: $0, durationMs: 9) }, seed: 1), .next])
    #expect(fresh.certain && fresh.live.state.current?.trackId == "y")
    #expect(!predict(room(), [.undo(commandId: "z")]).certain)
  }

  @Test("the host’s own lists stay unnamed, and nothing starts without a player")
  func limits() {
    let seeds = [QueueSeed(trackId: "x", durationMs: 9)]
    #expect(predict(room(), [.playTracks(tracks: seeds, seed: 1, context: .liked)]).live.state.context == nil)
    let album = PlaybackContext(type: .album, id: "a")
    #expect(predict(room(), [.playTracks(tracks: seeds, seed: 1, context: album)]).live.state.context == album)
    let silent = room({ $0.playing = false }, device: nil)
    let after = predict(silent, [.play(), .next, .enqueue(tracks: seeds, placement: .last)]).live
    #expect(!after.state.playing && after.state.current?.id == "now" && after.queue?.manual.count == 1)
  }

  @Test("an edit aimed at another song or speaker is left out")
  func guarded() {
    func pending(_ edit: JamEdit, entry: String? = nil, output: String? = nil) -> JamPending {
      JamPending(command: JamCommand(commandId: UUID().uuidString, command: edit, ifOutputId: output, ifEntryId: entry), now: 0)
    }
    var live = room()
    live.outputId = "room"
    let after = JamPrediction(live, pending: [
      pending(.session(.next), entry: "now"), pending(.session(.seek(positionMs: 9000)), entry: "now"),
      pending(.volume(0.9), output: "kitchen"), pending(.volume(0.2), output: "room"),
    ], participant: nil).live
    #expect(after.state.current?.id == "b" && after.state.positionMs == 0 && after.volume == 0.2)
  }
}
