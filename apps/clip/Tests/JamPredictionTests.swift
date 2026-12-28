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

  private func room(_ change: (inout SessionState) -> Void = { _ in }, device: String? = "Room",
                    queue: SessionQueue? = nil, allowLibraryEdits: Bool? = nil) -> JamSnapshot {
    var state = SessionState(current: entry("now"), playing: true, positionMs: 1000, anchorAt: 0)
    change(&state)
    return JamSnapshot(version: 1, queueVersion: 1, allowLibraryEdits: allowLibraryEdits, serverTime: 0, hostName: "Host",
                       members: [], deviceName: device, volume: 0.5, state: state,
                       queue: queue ?? SessionQueue(queue: [entry("b"), entry("c")]))
  }

  private func predict(_ live: JamSnapshot, _ edits: [SessionCommand], at now: Double = 0) -> JamPrediction {
    let pending = edits.enumerated().map { index, command in
      JamPending(command: JamCommand(commandId: "edit-\(index)", command: .session(command)), now: now)
    }
    return JamPrediction(live, pending: pending, participant: "guest")
  }

  private func predictEdits(_ live: JamSnapshot, _ edits: [JamEdit], at now: Double = 0) -> JamPrediction {
    let pending = edits.enumerated().map { index, edit in
      JamPending(command: JamCommand(commandId: "edit-\(index)", command: edit), now: now)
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
    #expect(!shuffled.certain && shuffled.live.state.shuffle && shuffled.live.queue?.queue.map(\.id) == ["b", "c"])
    #expect(shuffled.live.state.current?.id == "now")
    let unshuffled = predict(room({ $0.shuffle = true }), [.setShuffle(false, seed: 1), .next])
    #expect(!unshuffled.certain && !unshuffled.live.state.shuffle && unshuffled.live.queue?.queue.map(\.id) == ["b", "c"])
    #expect(unshuffled.live.state.current?.id == "now")
    // A no-op shuffle change leaves the predicted queue order intact.
    #expect(predict(room(), [.setShuffle(false, seed: 1), .next]).live.state.current?.id == "b")
    // Starting something else makes everything known again.
    let fresh = predict(room(), [.undo(commandId: "z"), .playTracks(tracks: ["x", "y"].map { .init(trackId: $0, durationMs: 9) }, seed: 1), .next])
    #expect(fresh.certain && fresh.live.state.current?.trackId == "y")
    #expect(!predict(room(), [.undo(commandId: "z")]).certain)
  }

  @Test("Continue from Here restores certainty only when it matches the playing song")
  func continueFromCertainty() {
    let album = PlaybackContext(type: .album, id: "a")
    let seeds = ["now", "y"].map { QueueSeed(trackId: $0, durationMs: 9) }

    let afterShuffle = predict(room(), [.setShuffle(true, seed: 1), .continueFrom(tracks: seeds, index: 0, seed: 1, context: album), .next])
    #expect(afterShuffle.certain)
    #expect(afterShuffle.live.state.current?.trackId == "y")
    #expect(afterShuffle.live.state.context == album)

    let afterUndo = predict(room(), [.undo(commandId: "z"), .continueFrom(tracks: seeds, index: 0, seed: 1, context: album), .next])
    #expect(afterUndo.certain)
    #expect(afterUndo.live.state.current?.trackId == "y")

    let afterWrap = predict(room({ $0.repeat = .all }, queue: SessionQueue(autoplayQueue: [entry("s")])),
                            [.next, .continueFrom(tracks: seeds, index: 0, seed: 1, context: album), .next])
    #expect(afterWrap.certain)
    #expect(afterWrap.live.state.current?.trackId == "y")

    let mismatched = [QueueSeed(trackId: "other", durationMs: 9), QueueSeed(trackId: "y", durationMs: 9)]
    let noOp = predict(room(), [.setShuffle(true, seed: 1), .continueFrom(tracks: mismatched, index: 0, seed: 1, context: album)])
    #expect(!noOp.certain)
    #expect(noOp.live.state.current?.id == "now")
  }

  @Test("queue-order commands wait for the server once order is uncertain, and Play respects repeat-all")
  func uncertainQueueAndPlay() {
    let base = room({ $0.playing = false },
                    queue: SessionQueue(manual: [entry("m1"), entry("m2")], queue: [entry("b"), entry("c")]))
    for cause: SessionCommand in [.setShuffle(true, seed: 1), .undo(commandId: "z")] {
      let jumped = predict(base, [cause, .playQueueEntry(entryId: "c")])
      #expect(!jumped.certain && jumped.live.state.current?.id == "now")
      #expect(jumped.live.queue?.queue.map(\.id) == ["b", "c"])

      let moved = predict(base, [cause, .moveInQueue(entryId: "c", toIndex: 0, toList: .queue)])
      #expect(moved.live.queue?.queue.map(\.id) == ["b", "c"])

      let removed = predict(base, [cause, .removeFromQueue(entryId: "b")])
      #expect(removed.live.queue?.queue.map(\.id) == ["b", "c"])

      let cleared = predict(base, [cause, .clearQueue])
      #expect(cleared.live.queue?.manual.map(\.id) == ["m1", "m2"])

      let played = predict(base, [cause, .play()])
      #expect(!played.live.state.playing && played.live.state.current?.id == "now")
    }

    // Play without a playable current entry advances like Next and must guard repeat-all cycles.
    let emptyRepeat = room({
      $0.current = nil
      $0.playing = false
      $0.repeat = .all
    }, queue: SessionQueue(autoplayQueue: [entry("s")]))
    let playEmpty = predict(emptyRepeat, [.play()])
    #expect(!playEmpty.certain && playEmpty.live.state.current == nil && !playEmpty.live.state.playing)

    let failedRepeat = room({
      $0.current = entry("dead", .failed)
      $0.playing = false
      $0.repeat = .all
    }, queue: SessionQueue(autoplayQueue: [entry("s")]))
    let playFailed = predict(failedRepeat, [.play()])
    #expect(!playFailed.certain && playFailed.live.state.current?.id == "dead" && !playFailed.live.state.playing)

    // Resuming a paused playable entry under repeat-all does not advance into withheld history.
    let pausedRepeat = room({
      $0.playing = false
      $0.repeat = .all
    }, queue: SessionQueue())
    let resumed = predict(pausedRepeat, [.play()])
    #expect(resumed.certain && resumed.live.state.playing && resumed.live.state.current?.id == "now")
  }

  @Test("shared library contexts survive prediction while private contexts and playerless volume stay out")
  func limits() {
    let seeds = [QueueSeed(trackId: "x", durationMs: 9)]
    let playlist = PlaybackContext(type: .playlist, id: "p1", title: "Party")
    let mix = PlaybackContext(type: .mix, id: "m1", title: "Mix")
    let album = PlaybackContext(type: .album, id: "a")

    // Older hosts without shared library strip personal contexts.
    for context in [playlist, mix, .liked] {
      #expect(predict(room(), [.playTracks(tracks: seeds, seed: 1, context: context)]).live.state.context == nil)
    }
    #expect(predict(room(), [.playTracks(tracks: seeds, seed: 1, context: album)]).live.state.context == album)

    // Hosts sharing their library (view-only or editable) keep playlist, mix and liked contexts.
    for editable in [false, true] {
      let shared = room(allowLibraryEdits: editable)
      for context in [playlist, mix, .liked] {
        #expect(predict(shared, [.playTracks(tracks: seeds, seed: 1, context: context)]).live.state.context == context)
        let cont = [QueueSeed(trackId: "now", durationMs: 9), QueueSeed(trackId: "x", durationMs: 9)]
        #expect(predict(shared, [.continueFrom(tracks: cont, index: 0, seed: 1, context: context)]).live.state.context == context)
      }
      // Search, history and arbitrary other contexts remain private even when sharing the library.
      #expect(predict(shared, [.playTracks(tracks: seeds, seed: 1, context: .search("q"))]).live.state.context == nil)
      #expect(predict(shared, [.playTracks(tracks: seeds, seed: 1, context: .init(type: .history, title: "History"))]).live.state.context == nil)
      #expect(predict(shared, [.playTracks(tracks: seeds, seed: 1, context: .init(type: .other, title: "Private"))]).live.state.context == nil)
    }

    // Nothing starts and volume does not change without an active player.
    let silent = room({ $0.playing = false }, device: nil)
    let after = predictEdits(silent, [.session(.play()), .session(.next), .volume(0.9),
                                      .session(.enqueue(tracks: seeds, placement: .last))]).live
    #expect(!after.state.playing && after.state.current?.id == "now" && after.volume == 0.5 && after.queue?.manual.count == 1)
    #expect(predictEdits(room(), [.volume(0.9)]).live.volume == 0.9)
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
