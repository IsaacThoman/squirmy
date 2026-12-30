import Foundation
import Synchronization
import Testing
@testable import SquirmyKit

// Ported from `packages/client-core/src/session/reducer.test.ts`. Where the TypeScript checks a
// no-op by identity (`toBe(session)`), these check equality with the input.

private func track(_ n: Int) -> String { "00000000-0000-4000-8000-" + String(format: "%012d", n) }
private let album = track(999)
private func seed(_ n: Int, durationMs: Int = 200_000, state: QueueEntryState? = nil, blocked: Bool? = nil) -> QueueSeed {
  QueueSeed(trackId: track(n), albumId: album, durationMs: durationMs, state: state, blocked: blocked)
}
private func seeds(_ ns: Int...) -> [QueueSeed] { ns.map { seed($0) } }
private func seeds(_ ns: [Int]) -> [QueueSeed] { ns.map { seed($0) } }

private let commandCounter = Atomic<Int>(0)

private func run(_ session: Session, _ command: AnySessionCommand, _ now: Double = 1000, _ deviceId: String? = "phone") -> Session {
  let n = commandCounter.add(1, ordering: .relaxed).newValue
  return reduceSession(session, SessionInput(command: command, now: now, commandId: "c\(n)", deviceId: deviceId))
}

private func run(_ session: Session, _ command: SessionCommand, _ now: Double = 1000, _ deviceId: String? = "phone") -> Session {
  run(session, .client(command), now, deviceId)
}

private func run(_ session: Session, _ command: ServerSessionCommand, _ now: Double = 1000, _ deviceId: String? = "phone") -> Session {
  run(session, .server(command), now, deviceId)
}

/// Plays tracks 1..count at t=0 on `phone`.
private func playing(_ count: Int = 5, startIndex: Int? = nil, shuffle: Bool? = nil, seed shuffleSeed: Int = 1, context: PlaybackContext? = nil) -> Session {
  run(.initial, .playTracks(tracks: seeds(range(1, count)), startIndex: startIndex, shuffle: shuffle, seed: shuffleSeed, context: context), 0)
}

private func range(_ from: Int, _ to: Int) -> [Int] { to < from ? [] : Array(from...to) }
private func trackNumbers(_ entries: [QueueEntry]) -> [Int] { entries.map { Int($0.trackId.suffix(12))! } }
private func currentTrack(_ session: Session) -> Int? { session.current.map { Int($0.trackId.suffix(12))! } }

@Suite("playback speed")
struct PlaybackSpeedTests {
  @Test("defaults older session state to normal speed")
  func defaultsOlderStateToNormalSpeed() throws {
    let state = playing().state
    #expect(state.rate == 1)
    var json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(state)) as? [String: Any])
    json.removeValue(forKey: "rate")
    let decoded = try JSONDecoder().decode(SessionState.self, from: JSONSerialization.data(withJSONObject: json))
    #expect(decoded.rate == 1)
  }

  @Test("anchors the old position before applying a new rate")
  func anchorsBeforeNewRate() {
    let slow = run(playing(), .setRate(0.5), 10_000)
    #expect(positionAt(slow, 14_000) == 12_000)
    let fast = run(slow, .setRate(2), 14_000)
    #expect(fast.positionMs == 12_000)
    #expect(fast.anchorAt == 14_000)
    #expect(fast.rate == 2)
    #expect(positionAt(fast, 18_000) == 20_000)
    #expect(positionAt(fast, 200_000) == 200_000)
    #expect(run(fast, .setRate(2.1), 18_000) == fast)
  }

  @Test("scales only the sleep timers that follow the music")
  func scalesOnlyMusicSleepTimers() {
    var session = run(playing(2), .setRate(2), 0)
    session = run(session, .setSleepTimer(.track), 0)
    #expect(sleepRemainingMs(session, now: 5000) == 95_000)
    session = run(session, .setSleepTimer(.queue), 5000)
    #expect(sleepRemainingMs(session, now: 5000) == 195_000)
    session = run(session, .setSleepTimer(.time(durationMs: 300_000)), 5000)
    #expect(sleepRemainingMs(session, now: 6000) == 299_000)
  }

  @Test("keeps the rate through pause, seek, sync and a track boundary")
  func keepsRateThroughEverything() {
    let fast = run(playing(2), .setRate(2), 0)
    let paused = run(fast, .pause, 3000)
    #expect(positionAt(paused, 4000) == 6000)
    let sought = run(paused, .seek(positionMs: 15_000), 5000)
    let resumed = run(sought, .play(), 6000)
    #expect(positionAt(resumed, 7000) == 17_000)
    let synced = run(resumed, .syncPosition(entryId: fast.current!.id, positionMs: 18_000, stalled: true), 7000)
    #expect(positionAt(synced, 7500) == 18_000)
    let next = run(resumed, .trackEnded(entryId: fast.current!.id), 99_000)
    #expect(next.rate == 2)
    #expect(next.positionMs == 0)
    #expect(next.anchorAt == 99_000)
    #expect(positionAt(next, 100_000) == 2000)
  }
}

@Suite("reduceSession")
struct ReduceSessionTests {
  @Test("returns the same object for invalid and unknown commands")
  func invalidCommands() {
    let session = playing()
    #expect(run(session, .seek(positionMs: -5)) == session)
    // An unknown command type cannot be expressed in Swift: the enums are closed.
    #expect(run(session, .playTracks(tracks: [], seed: 1)) == session)
    #expect(reduceSession(session, SessionInput(.pause, now: .nan, commandId: "x")) == session)
  }

  @Suite("playTracks")
  struct PlayTracks {
    @Test("starts the first track and queues the rest")
    func startsFirstTrack() {
      let session = playing(3, context: PlaybackContext(type: .album, id: album, title: "A"))
      #expect(currentTrack(session) == 1)
      #expect(trackNumbers(session.upcoming) == [2, 3])
      #expect(session.playing == true)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 0)
      #expect(session.activeDeviceId == "phone")
      #expect(session.playOrder == [])
      #expect(session.context?.id == album)
    }

    @Test("starts at startIndex with the earlier tracks behind it, unplayed, without shuffle")
    func startsAtStartIndex() {
      let session = playing(5, startIndex: 2)
      #expect(currentTrack(session) == 3)
      #expect(trackNumbers(session.upcoming) == [4, 5])
      #expect(trackNumbers(session.playedInCycle) == [1, 2])
      #expect(session.history == [])
    }

    @Test("clamps startIndex")
    func clampsStartIndex() {
      #expect(currentTrack(playing(3, startIndex: 10)) == 3)
    }

    @Test("drops the suggestions made for what played before")
    func dropsSuggestions() {
      var session = run(playing(1), .setAutoplayQueue(seeds(50, 51)))
      session = run(session, .playTracks(tracks: seeds(50, 60), seed: 1))
      #expect(currentTrack(session) == 50)
      #expect(session.autoplayQueue == [])
    }

    @Test("derives entry ids from the command id")
    func derivesEntryIds() {
      let session = reduceSession(.initial, SessionInput(.playTracks(tracks: seeds(1, 2), seed: 1), now: 0, commandId: "abc"))
      #expect([session.current!.id] + session.upcoming.map(\.id) == ["abc.0", "abc.1"])
    }

    @Test("with shuffle and a start index, queues every other track in shuffled order")
    func shuffleWithStartIndex() {
      let session = playing(6, startIndex: 3, shuffle: true)
      #expect(currentTrack(session) == 4)
      #expect(trackNumbers(session.upcoming).sorted() == [1, 2, 3, 5, 6])
      #expect(session.shuffle == true)
      #expect(session.playedInCycle == [])
      let collection = ([session.current!] + session.upcoming).sorted { $0.trackId < $1.trackId }
      #expect(session.playOrder == collection.map(\.id))
    }

    @Test("with shuffle and no start index, starts at the first of the shuffled order")
    func shuffleWithoutStartIndex() {
      let a = playing(6, shuffle: true, seed: 7)
      let b = playing(6, shuffle: true, seed: 7)
      #expect(currentTrack(a) == currentTrack(b))
      #expect(trackNumbers(a.upcoming) == trackNumbers(b.upcoming))
      #expect(a.upcoming.count == 5)
    }

    @Test("moves the previous current entry to history and resets the cycle")
    func movesPreviousToHistory() {
      var session = playing(2)
      session = run(session, .next)
      session = run(session, .playTracks(tracks: seeds(7), seed: 1))
      #expect(trackNumbers(session.history) == [1, 2])
      #expect(session.playedInCycle == [])
    }

    @Test("starts a preparing entry stalled at 0")
    func startsPreparingStalled() {
      let session = run(.initial, .playTracks(tracks: [seed(1, state: .preparing)], seed: 1))
      #expect(session.playing == true)
      #expect(session.stalled == true)
      #expect(session.positionMs == 0)
      #expect(positionAt(session, 60_000) == 0)
    }
  }

  @Suite("position")
  struct Position {
    @Test("advances from the anchor while playing and caps at the duration")
    func advancesAndCaps() {
      let session = playing()
      #expect(positionAt(session, 5000) == 5000)
      #expect(positionAt(session, 10_000_000) == 200_000)
    }

    @Test("does not cap when the duration is unknown")
    func doesNotCapUnknown() {
      let session = run(.initial, .playTracks(tracks: [seed(1, durationMs: 0)], seed: 1), 0)
      #expect(positionAt(session, 500_000) == 500_000)
    }

    @Test("is 0 without a current entry")
    func zeroWithoutCurrent() {
      #expect(positionAt(Session.initial, 5000) == 0)
    }
  }

  @Suite("play and pause")
  struct PlayAndPause {
    @Test("pause re-anchors at the current position")
    func pauseReanchors() {
      let session = run(playing(), .pause, 4000)
      #expect(session.playing == false)
      #expect(session.positionMs == 4000)
      #expect(session.anchorAt == 4000)
      #expect(positionAt(session, 9000) == 4000)
    }

    @Test("play resumes from the paused position")
    func playResumes() {
      let session = run(run(playing(), .pause, 4000), .play(), 6000)
      #expect(session.playing == true)
      #expect(session.positionMs == 4000)
      #expect(session.anchorAt == 6000)
    }

    @Test("play at the end restarts the track")
    func playAtEndRestarts() {
      var session = run(.initial, .playTracks(tracks: seeds(1), seed: 1), 0)
      session = run(session, .trackEnded(entryId: session.current!.id), 200_000)
      #expect(session.playing == false)
      #expect(session.positionMs == 200_000)
      let restarted = run(session, .play(), 300_000)
      #expect(restarted.playing == true)
      #expect(restarted.positionMs == 0)
      #expect(restarted.anchorAt == 300_000)
    }

    @Test("play with nothing current starts the queue")
    func playWithNothingCurrent() {
      let session = run(.initial, .enqueue(tracks: seeds(1, 2), placement: .last))
      #expect(session.current == nil)
      let started = run(session, .play())
      #expect(currentTrack(started) == 1)
      #expect(started.playing == true)
    }

    @Test("are no-ops in the state they ask for")
    func noOps() {
      let session = playing()
      #expect(run(session, .play()) == session)
      let paused = run(session, .pause)
      #expect(run(paused, .pause) == paused)
      #expect(run(.initial, .play()) == Session.initial)
    }
  }

  @Suite("active device")
  struct ActiveDevice {
    @Test("is claimed by the device that starts playback when none is active")
    func claimedWhenNoneActive() {
      #expect(playing().activeDeviceId == "phone")
      let paused = run(playing(), .deviceLost(deviceId: "phone"))
      #expect(run(paused, .play(), 2000, "web").activeDeviceId == "web")
    }

    @Test("is not claimed without a device id or without playback")
    func notClaimedWithoutDeviceOrPlayback() {
      let queued = run(.initial, .enqueue(tracks: seeds(1), placement: .last), 0, "web")
      #expect(queued.activeDeviceId == nil)
      #expect(reduceSession(.initial, SessionInput(.playTracks(tracks: seeds(1), seed: 1), now: 0, commandId: "x")).activeDeviceId == nil)
    }

    @Test("does not change when another device starts playback")
    func doesNotChangeForOtherDevice() {
      let paused = run(playing(), .pause)
      #expect(run(paused, .play(), 2000, "web").activeDeviceId == "phone")
    }

    @Test("takes over from an away active device when another playable device starts playback")
    func takesOverFromAwayActiveDevice() {
      var stalled = playing(3)
      stalled.stalled = true

      let fromTracks = reduceSession(stalled, SessionInput(.playTracks(tracks: seeds(4, 5), seed: 1), now: 2000, commandId: "c1", deviceId: "web", activeDeviceAway: true))
      #expect(fromTracks.activeDeviceId == "web" && fromTracks.playing && !fromTracks.stalled)

      let fromQueue = reduceSession(stalled, SessionInput(.playQueueEntry(entryId: stalled.upcoming[0].id), now: 2000, commandId: "c2", deviceId: "web", activeDeviceAway: true))
      #expect(fromQueue.activeDeviceId == "web" && fromQueue.playing && !fromQueue.stalled)

      let fromNext = reduceSession(stalled, SessionInput(.next, now: 2000, commandId: "c3", deviceId: "web", activeDeviceAway: true))
      #expect(fromNext.activeDeviceId == "web" && fromNext.playing && !fromNext.stalled)

      let fromPrevious = reduceSession(stalled, SessionInput(.previous(), now: 0, commandId: "c3b", deviceId: "web", activeDeviceAway: true))
      #expect(fromPrevious.activeDeviceId == "web" && fromPrevious.playing && !fromPrevious.stalled)

      let fromPlayWhilePlaying = reduceSession(stalled, SessionInput(.play(), now: 2000, commandId: "c4", deviceId: "web", activeDeviceAway: true))
      #expect(fromPlayWhilePlaying.activeDeviceId == "web" && fromPlayWhilePlaying.playing && !fromPlayWhilePlaying.stalled)
      #expect(fromPlayWhilePlaying.positionMs == 0 && fromPlayWhilePlaying.anchorAt == 2000)

      // Even when now == anchorAt and positionMs == 0, taking over from an away device still updates activeDeviceId and clears stalled.
      let fromPlaySameAnchor = reduceSession(stalled, SessionInput(.play(), now: 0, commandId: "c4b", deviceId: "web", activeDeviceAway: true))
      #expect(fromPlaySameAnchor.activeDeviceId == "web" && fromPlaySameAnchor.playing && !fromPlaySameAnchor.stalled)

      let pausedStalled = run(stalled, .pause, 2000)
      let fromResume = reduceSession(pausedStalled, SessionInput(.play(), now: 3000, commandId: "c5", deviceId: "web", activeDeviceAway: true))
      #expect(fromResume.activeDeviceId == "web" && fromResume.playing && !fromResume.stalled)

      // Taking over a preparing entry keeps stalled true.
      let preparing = run(.initial, .playTracks(tracks: [seed(1, state: .preparing)], seed: 1), 0)
      let tookPreparing = reduceSession(preparing, SessionInput(.play(), now: 1000, commandId: "c5b", deviceId: "web", activeDeviceAway: true))
      #expect(tookPreparing.activeDeviceId == "web" && tookPreparing.playing && tookPreparing.stalled)

      // playHere takeover also clears stale stalled state from the old device.
      let playHereTakeover = reduceSession(pausedStalled, SessionInput(.play(playHere: true), now: 3000, commandId: "c5c", deviceId: "web"))
      #expect(playHereTakeover.activeDeviceId == "web" && playHereTakeover.playing && !playHereTakeover.stalled)

      // Non-playback edits and pauses leave the away device active while it has time to return.
      let enqueued = reduceSession(stalled, SessionInput(.enqueue(tracks: seeds(9), placement: .last), now: 2000, commandId: "c6", deviceId: "web", activeDeviceAway: true))
      #expect(enqueued.activeDeviceId == "phone")

      let paused = reduceSession(stalled, SessionInput(.pause, now: 2000, commandId: "c7", deviceId: "web", activeDeviceAway: true))
      #expect(paused.activeDeviceId == "phone")

      // A remote-only client (no deviceId) never claims playback, and an unsolicited playHere keeps its guard.
      let byRemote = reduceSession(stalled, SessionInput(.playTracks(tracks: seeds(4), seed: 1), now: 2000, commandId: "c8", activeDeviceAway: true))
      #expect(byRemote.activeDeviceId == "phone")

      let unsolicited = reduceSession(stalled, SessionInput(.play(playHere: true), now: 2000, commandId: "c9", deviceId: "web", activeDeviceAway: true))
      #expect(unsolicited == stalled)
    }

    @Test("transfer re-anchors and moves playback")
    func transferReanchors() {
      let session = run(playing(), .transfer(deviceId: "web"), 7000)
      #expect(session.activeDeviceId == "web")
      #expect(session.playing == true)
      #expect(session.positionMs == 7000)
      #expect(session.anchorAt == 7000)
      let stopped = run(session, .transfer(deviceId: "web", play: false), 8000)
      #expect(stopped.playing == false)
      #expect(stopped.positionMs == 8000)
      #expect(run(session, .transfer(deviceId: "web"), 9000) == session)
    }

    @Test("transfer cannot start playback without a current entry")
    func transferWithoutCurrent() {
      let session = run(.initial, .transfer(deviceId: "web", play: true))
      #expect(session.playing == false)
      #expect(session.activeDeviceId == "web")
    }

    @Test("deviceLost pauses at the computed position and clears the device")
    func deviceLostPauses() {
      let session = run(playing(), .deviceLost(deviceId: "phone"), 12_000)
      #expect(session.playing == false)
      #expect(session.positionMs == 12_000)
      #expect(session.activeDeviceId == nil)
      let other = playing()
      #expect(run(other, .deviceLost(deviceId: "web")) == other)
    }
  }

  @Suite("next and track end")
  struct NextAndTrackEnd {
    @Test("next plays the queue head and records history")
    func nextPlaysQueueHead() {
      let session = run(playing(3), .next, 5000)
      #expect(currentTrack(session) == 2)
      #expect(trackNumbers(session.upcoming) == [3])
      #expect(trackNumbers(session.history) == [1])
      #expect(trackNumbers(session.playedInCycle) == [1])
      #expect(session.playing == true)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 5000)
    }

    @Test("next while paused starts playing")
    func nextWhilePaused() {
      let paused = run(playing(3), .pause)
      #expect(run(paused, .next).playing == true)
    }

    @Test("at the end of the queue pauses at the end of the current track")
    func endOfQueuePauses() {
      var session = playing(1)
      session = run(session, .setAutoplay(false))
      session = run(session, .next, 3000)
      #expect(currentTrack(session) == 1)
      #expect(session.playing == false)
      #expect(session.positionMs == 200_000)
    }

    @Test("continues from the autoplay queue when the queue runs out")
    func continuesFromAutoplay() {
      var session = playing(1)
      session = run(session, .setAutoplayQueue(seeds(50, 51)))
      session = run(session, .trackEnded(entryId: session.current!.id))
      #expect(currentTrack(session) == 50)
      // A suggestion keeps its mark as it plays, so a player says it plays from Autoplay.
      #expect(session.current?.autoplay == true)
      #expect(trackNumbers(session.autoplayQueue) == [51])
      let off = run(run(playing(1), .setAutoplayQueue(seeds(50))), .setAutoplay(false))
      #expect(currentTrack(run(off, .next)) == 1)
    }

    @Test("trackEnded is ignored unless it names the current entry")
    func trackEndedNamesCurrent() {
      let session = playing(3)
      #expect(run(session, .trackEnded(entryId: "nope")) == session)
      let ended = run(session, .trackEnded(entryId: session.current!.id))
      #expect(run(ended, .trackEnded(entryId: session.current!.id)) == ended)
    }

    @Test("trackEnded from a device other than the active one is ignored")
    func trackEndedFromOtherDevice() {
      let session = playing(3)
      #expect(run(session, .trackEnded(entryId: session.current!.id), 1000, "web") == session)
    }

    @Test("repeat one restarts the track under a fresh id on trackEnded, but next still advances")
    func repeatOne() {
      var session = run(playing(3), .setRepeat(.one))
      let first = session.current!
      session = run(session, .trackEnded(entryId: first.id), 200_000)
      #expect(session.current?.trackId == first.trackId)
      #expect(session.current!.id != first.id)
      #expect(session.history.last == first)
      #expect(session.playing == true)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 200_000)
      #expect(currentTrack(run(session, .next)) == 2)
    }

    @Test("repeat all starts a new cycle in the order played")
    func repeatAllNewCycle() {
      var session = run(playing(3), .setRepeat(.all))
      for _ in 0..<3 { session = run(session, .trackEnded(entryId: session.current!.id)) }
      #expect(currentTrack(session) == 1)
      #expect(trackNumbers(session.upcoming) == [2, 3])
      #expect(session.playedInCycle == [])
      let ids = [session.current!.id] + session.upcoming.map(\.id) + session.history.map(\.id)
      #expect(Set(ids).count == ids.count)
    }

    @Test("repeat all with shuffle keeps the new cycle in playOrder, in collection order")
    func repeatAllWithShuffle() {
      var session = run(playing(4, shuffle: true), .setRepeat(.all))
      for _ in 0..<4 { session = run(session, .next) }
      let cycle = [session.current!] + session.upcoming
      #expect(trackNumbers(cycle).sorted() == [1, 2, 3, 4])
      #expect(session.playOrder == cycle.sorted { $0.trackId < $1.trackId }.map(\.id))
      session = run(session, .setShuffle(false, seed: 0))
      #expect(trackNumbers(session.playedInCycle + [session.current!] + session.upcoming) == [1, 2, 3, 4])
    }

    @Test("history is bounded")
    func historyBounded() {
      var session = playing(historyLimit + 10)
      for _ in 0..<(historyLimit + 5) { session = run(session, .next) }
      #expect(session.history.count == historyLimit)
      #expect(trackNumbers(session.history).last == historyLimit + 5)
    }
  }

  @Suite("previous")
  struct Previous {
    @Test("steps back through history within the first 3 seconds")
    func stepsBack() {
      var session = run(playing(3), .next, 1000)
      session = run(session, .previous(), 2000)
      #expect(currentTrack(session) == 1)
      #expect(trackNumbers(session.upcoming) == [2, 3])
      #expect(session.history == [])
      #expect(session.playedInCycle == [])
    }

    @Test("restarts the track after 3 seconds")
    func restartsAfterThreeSeconds() {
      let session = run(playing(3), .previous(), 3000)
      #expect(currentTrack(session) == 1)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 3000)
    }

    @Test("restarts the track when there is no history")
    func restartsWithoutHistory() {
      let session = run(playing(3), .previous(), 1000)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 1000)
    }

    @Test("keeps the entry it puts back in the queue in playOrder with shuffle")
    func keepsEntryInPlayOrder() {
      var session = run(playing(4, shuffle: true), .next, 1000)
      let current = session.current!
      session = run(session, .previous(), 1500)
      #expect(session.upcoming[0] == current)
      #expect(session.playOrder.filter { $0 == current.id }.count == 1)
    }

    @Test("with nothing current and no history is a no-op")
    func noOpWhenEmpty() {
      let session = Session.initial
      #expect(run(session, .previous()) == session)
    }

    @Test("with restart: false steps back however far into the track")
    func restartFalseStepsBack() {
      var session = run(playing(3), .next, 1000)
      session = run(session, .previous(restart: false), 60_000)
      #expect(currentTrack(session) == 1)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 60_000)
      #expect(trackNumbers(session.upcoming) == [2, 3])
    }

    @Test("with restart: false and nothing to step back to is a no-op")
    func restartFalseNoOp() {
      let session = playing(3)
      #expect(run(session, .previous(restart: false), 60_000) == session)
    }
  }

  @Suite("a collection started from one of its tracks")
  struct CollectionStartedMidway {
    private func album11() -> Session { playing(11, startIndex: 2, context: PlaybackContext(type: .album, id: album, title: "Dummy")) }

    @Test("previous goes back to the track before the start, then the one before that")
    func previousGoesBack() {
      var session = album11()
      session = run(session, .previous(), 1000)
      #expect(currentTrack(session) == 2)
      #expect(trackNumbers(session.upcoming) == range(3, 11))
      session = run(session, .previous(), 1500)
      #expect(currentTrack(session) == 1)
      // The first track restarts rather than going back to what played before the album.
      let restarted = run(session, .previous(), 2000)
      #expect(restarted.positionMs == 0)
      #expect(restarted.anchorAt == 2000)
      #expect(restarted.current == session.current)
    }

    @Test("previous never goes back past the start of the collection into what played before")
    func previousStopsAtCollectionStart() {
      var session = playing(3)
      session = run(session, .next)
      session = run(session, .playTracks(tracks: seeds(20, 21), seed: 1), 5000)
      session = run(session, .previous(), 6000)
      #expect(currentTrack(session) == 20)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 6000)
      #expect(trackNumbers(session.history) == [1, 2])
    }

    @Test("repeat all comes round to the first track after the last")
    func repeatAllComesRound() {
      var session = run(playing(11, startIndex: 10), .setRepeat(.all))
      #expect(session.upcoming == [])
      session = run(session, .trackEnded(entryId: session.current!.id))
      #expect(currentTrack(session) == 1)
      #expect(trackNumbers(session.upcoming) == range(2, 11))
    }

    @Test("repeat all after starting in the middle plays the whole collection in order")
    func repeatAllFromMiddle() {
      var session = run(album11(), .setRepeat(.all))
      var heard: [Int] = [currentTrack(session)!]
      for _ in 0..<12 {
        session = run(session, .trackEnded(entryId: session.current!.id))
        heard.append(currentTrack(session)!)
      }
      #expect(heard == range(3, 11) + range(1, 4))
    }

    @Test("repeat all leaves out what was added with Play next")
    func repeatAllLeavesOutPlayNext() {
      var session = run(playing(2), .setRepeat(.all))
      session = run(session, .enqueue(tracks: seeds(9), placement: .next))
      for _ in 0..<3 { session = run(session, .trackEnded(entryId: session.current!.id)) }
      #expect(currentTrack(session) == 1)
      #expect(trackNumbers(session.upcoming) == [2])
    }

    @Test("shuffle on takes in the tracks before the start, and shuffle off puts them back behind")
    func shuffleOnTakesInTracksBefore() {
      var session = album11()
      session = run(session, .setShuffle(true, seed: 11))
      #expect(trackNumbers(session.upcoming).sorted() == [1, 2] + range(4, 11))
      #expect(session.playedInCycle == [])
      session = run(session, .setShuffle(false, seed: 0))
      #expect(currentTrack(session) == 3)
      #expect(trackNumbers(session.upcoming) == range(4, 11))
      #expect(trackNumbers(session.playedInCycle) == [1, 2])
    }

    @Test("shuffle on leaves the tracks already heard behind")
    func shuffleOnLeavesHeard() {
      var session = playing(5)
      session = run(session, .next)
      session = run(session, .next)
      session = run(session, .setShuffle(true, seed: 4))
      #expect(trackNumbers(session.playedInCycle) == [1, 2])
      #expect(trackNumbers(session.upcoming).sorted() == [4, 5])
    }

    @Test("shuffle off continues in collection order after the current track")
    func shuffleOffContinuesInOrder() {
      var session = playing(8, shuffle: true, seed: 5)
      for _ in 0..<3 { session = run(session, .next) }
      let at = currentTrack(session)!
      session = run(session, .setShuffle(false, seed: 0))
      #expect(currentTrack(session) == at)
      #expect(trackNumbers(session.upcoming) == range(at + 1, 8))
      #expect(trackNumbers(session.playedInCycle).sorted() == range(1, at - 1))
      let ids = ([session.current!] + session.upcoming + session.history + session.autoplayQueue).map(\.id)
      #expect(Set(ids).count == ids.count)
    }

    @Test("shuffle leaves the songs queued by hand as they are")
    func shuffleLeavesManual() {
      var session = run(playing(8), .enqueue(tracks: seeds(20, 21), placement: .last))
      let manual = session.manual
      session = run(session, .setShuffle(true, seed: 8))
      #expect(session.manual == manual)
      #expect(!session.playOrder.contains(manual[0].id))
      session = run(session, .setShuffle(false, seed: 0))
      #expect(session.manual == manual)
      #expect(trackNumbers(session.upcoming) == range(2, 8))
    }

    @Test("shuffle on does not bring back songs heard past the 50-entry history cap")
    func shufflePastHistoryCap() {
      var session = playing(56)
      for _ in 0..<51 { session = run(session, .trackEnded(entryId: session.current!.id)) }
      #expect(currentTrack(session) == 52)
      #expect(session.history.count == historyLimit)
      #expect(session.playedInCycle.count == 51)
      #expect(session.playedInCycle.allSatisfy { $0.skipped == nil })

      let shuffled = run(session, .setShuffle(true, seed: 7))
      #expect(currentTrack(shuffled) == 52)
      #expect(trackNumbers(shuffled.upcoming).sorted() == [53, 54, 55, 56])
      #expect(shuffled.playedInCycle.count == 51)
      #expect(shuffled.upcoming.allSatisfy { $0.skipped == nil })
    }

    @Test("shuffle on does not bring back heard songs after clearHistory, manual queue, or repeat-one eviction")
    func shuffleAfterHistoryClearedOrEvicted() {
      var cleared = playing(10)
      for _ in 0..<3 { cleared = run(cleared, .trackEnded(entryId: cleared.current!.id)) }
      cleared = run(cleared, .clearHistory)
      let clearedShuf = run(cleared, .setShuffle(true, seed: 3))
      #expect(trackNumbers(clearedShuf.upcoming).sorted() == [5, 6, 7, 8, 9, 10])
      #expect(trackNumbers(clearedShuf.playedInCycle) == [1, 2, 3])

      var manual = playing(10)
      manual = run(manual, .trackEnded(entryId: manual.current!.id))
      manual = run(manual, .enqueue(tracks: (0..<historyLimit).map { seed(100 + $0) }, placement: .last))
      for _ in 0..<historyLimit { manual = run(manual, .trackEnded(entryId: manual.current!.id)) }
      let manualShuf = run(manual, .setShuffle(true, seed: 4))
      #expect(trackNumbers(manualShuf.upcoming).sorted() == [3, 4, 5, 6, 7, 8, 9, 10])
      #expect(trackNumbers(manualShuf.playedInCycle) == [1, 2])

      var repeated = playing(10)
      repeated = run(repeated, .trackEnded(entryId: repeated.current!.id))
      repeated = run(repeated, .setRepeat(.one))
      for _ in 0..<historyLimit { repeated = run(repeated, .trackEnded(entryId: repeated.current!.id)) }
      let repeatedShuf = run(repeated, .setShuffle(true, seed: 5))
      #expect(trackNumbers(repeatedShuf.upcoming).sorted() == [3, 4, 5, 6, 7, 8, 9, 10])
      #expect(trackNumbers(repeatedShuf.playedInCycle) == [1])
    }

    @Test("tracks genuinely bypassed entries across startIndex, continueFrom, forward jump, unshuffle/reshuffle, rewind and repeat-all without leaking skipped")
    func skippedLifecycleAndParity() throws {
      // startIndex + 51 natural endings
      var started = playing(58, startIndex: 2)
      #expect(started.playedInCycle.map(\.skipped) == [true, true])
      for _ in 0..<51 { started = run(started, .trackEnded(entryId: started.current!.id)) }
      let startedShuf = run(started, .setShuffle(true, seed: 9))
      #expect(trackNumbers(startedShuf.upcoming).sorted() == [1, 2, 55, 56, 57, 58])
      #expect(startedShuf.upcoming.allSatisfy { $0.skipped == nil })

      // continueFrom
      var cont = playing(3)
      cont = run(cont, .continueFrom(tracks: seeds(20, 21, 1, 22, 23), index: 2, seed: 1, context: PlaybackContext(type: .album, id: "b", title: "B")))
      #expect(cont.playedInCycle.map(\.skipped) == [true, true])
      let contShuf = run(run(cont, .clearHistory), .setShuffle(true, seed: 6))
      #expect(trackNumbers(contShuf.upcoming).sorted() == [20, 21, 22, 23])
      #expect(contShuf.upcoming.allSatisfy { $0.skipped == nil })

      // forward jump
      let jumpBase = playing(8)
      let jumped = run(jumpBase, .playQueueEntry(entryId: jumpBase.upcoming[3].id))
      #expect(jumped.playedInCycle.map(\.skipped) == [nil, true, true, true])
      let jumpedShuf = run(run(jumped, .clearHistory), .setShuffle(true, seed: 8))
      #expect(trackNumbers(jumpedShuf.playedInCycle) == [1])
      #expect(trackNumbers(jumpedShuf.upcoming).sorted() == [2, 3, 4, 6, 7, 8])
      #expect(jumpedShuf.upcoming.allSatisfy { $0.skipped == nil })

      // unshuffle -> reshuffle preserves earlier-rank heard entries past history cap
      var session = playing(60, shuffle: true, seed: 17)
      for _ in 0..<52 { session = run(session, .trackEnded(entryId: session.current!.id)) }
      let at = currentTrack(session)!
      let heardBefore = Set(trackNumbers(session.playedInCycle))
      let unheardBefore = Set(trackNumbers(session.upcoming))
      let unshuffled = run(session, .setShuffle(false, seed: 0))
      #expect(unshuffled.upcoming.allSatisfy { $0.skipped == nil })
      let reshuffled = run(run(unshuffled, .clearHistory), .setShuffle(true, seed: 23))
      #expect(trackNumbers(reshuffled.playedInCycle).sorted() == heardBefore.filter { $0 < at }.sorted())
      #expect(trackNumbers(reshuffled.upcoming).sorted() == (unheardBefore.filter { $0 < at } + range(at + 1, 60)).sorted())

      // previous, rewind, repeat-all never leak skipped
      let withSkipped = playing(6, startIndex: 3)
      let prev = run(withSkipped, .previous(restart: false))
      #expect(prev.current?.skipped == nil)
      #expect(prev.upcoming.allSatisfy { $0.skipped == nil })
      let rewound = run(withSkipped, .playQueueEntry(entryId: withSkipped.playedInCycle[0].id))
      #expect(rewound.current?.skipped == nil)
      #expect(rewound.upcoming.allSatisfy { $0.skipped == nil })
      var wrapped = run(playing(4, startIndex: 2), .setRepeat(.all))
      wrapped = run(wrapped, .trackEnded(entryId: wrapped.current!.id))
      wrapped = run(wrapped, .trackEnded(entryId: wrapped.current!.id))
      #expect(currentTrack(wrapped) == 1)
      #expect(wrapped.current?.skipped == nil)
      #expect(wrapped.upcoming.allSatisfy { $0.skipped == nil })

      // pre-upgrade conservative behavior
      var legacy = playing(6, startIndex: 2)
      legacy.history = []
      legacy.playedInCycle = legacy.playedInCycle.map { var e = $0; e.skipped = nil; return e }
      let legacyShuf = run(legacy, .setShuffle(true, seed: 12))
      #expect(trackNumbers(legacyShuf.playedInCycle) == [1, 2])
      #expect(trackNumbers(legacyShuf.upcoming).sorted() == [4, 5, 6])

      // QueueEntry JSON encoding omits skipped when nil/false and writes true when true
      let encodedSkipped = try String(decoding: JSONEncoder().encode(withSkipped.playedInCycle[0]), as: UTF8.self)
      #expect(encodedSkipped.contains("\"skipped\":true"))
      let encodedHeard = try String(decoding: JSONEncoder().encode(withSkipped.current!), as: UTF8.self)
      #expect(!encodedHeard.contains("\"skipped\""))
    }

    @Test("repeat one keeps the current track's playOrder slot while shuffled")
    func repeatOneKeepsPlayOrderSlot() {
      var session = run(playing(6, shuffle: true, seed: 5), .setRepeat(.one))
      session = run(session, .next)
      session = run(session, .next)
      let at = currentTrack(session)!
      let beforeOrder = session.playOrder
      let beforeRank = beforeOrder.firstIndex(of: session.current!.id)!

      session = run(session, .trackEnded(entryId: session.current!.id))
      session = run(session, .trackEnded(entryId: session.current!.id))
      #expect(session.playOrder.count == beforeOrder.count)
      #expect(session.playOrder[beforeRank] == session.current!.id)
      #expect(session.current?.skipped == nil)
      #expect(session.history.allSatisfy { $0.skipped == nil })

      let unshuffled = run(session, .setShuffle(false, seed: 0))
      #expect(currentTrack(unshuffled) == at)
      #expect(trackNumbers(unshuffled.upcoming) == range(at + 1, 6))
      #expect(trackNumbers(unshuffled.playedInCycle) == range(1, at - 1))
    }

    @Test("stopping at the end of a shuffled queue retains playOrder for shuffle off, while entering autoplay clears it")
    func endOfShuffledQueueRetainsPlayOrderUntilAutoplay() {
      var session = run(playing(4, shuffle: true, seed: 3), .setAutoplay(false))
      while !session.upcoming.isEmpty {
        session = run(session, .trackEnded(entryId: session.current!.id))
      }
      let lastTrack = currentTrack(session)!
      let stopped = run(session, .trackEnded(entryId: session.current!.id))
      #expect(!stopped.playing)
      #expect(!stopped.playOrder.isEmpty)
      let unshuffled = run(stopped, .setShuffle(false, seed: 0))
      #expect(currentTrack(unshuffled) == lastTrack)
      #expect(trackNumbers(unshuffled.upcoming) == range(lastTrack + 1, 4))
      #expect(trackNumbers(unshuffled.playedInCycle) == range(1, lastTrack - 1))

      // Entering autoplay clears playOrder.
      var withAutoplay = run(session, .setAutoplay(true))
      withAutoplay = run(withAutoplay, .setAutoplayQueue(seeds(50, 51)))
      let enteredAutoplay = run(withAutoplay, .trackEnded(entryId: withAutoplay.current!.id))
      #expect(currentTrack(enteredAutoplay) == 50)
      #expect(enteredAutoplay.playOrder.isEmpty)
    }
  }

  @Suite("updateTracks")
  struct UpdateTracks {
    @Test("rewrites every entry of a merged track, keeping entry ids and states")
    func rewritesMergedTrack() {
      var session = run(playing(3), .enqueue(tracks: seeds(1), placement: .last))
      let before = session
      session = run(session, .updateTracks(tracks: [.init(trackId: track(1), id: track(40), durationMs: 209_226)], albums: [.init(albumId: album, id: track(41))]))
      var expected = before.current!
      expected.trackId = track(40)
      expected.durationMs = 209_226
      expected.albumId = track(41)
      #expect(session.current == expected)
      #expect(session.manual[0].id == before.manual[0].id)
      #expect(session.manual[0].trackId == track(40))
      #expect(session.upcoming[0].trackId == track(2))
      #expect(session.upcoming[0].albumId == track(41))
    }

    @Test("caps the position at a shorter length and is a no-op when nothing changes")
    func capsPosition() {
      var session = run(run(playing(1), .seek(positionMs: 150_000), 1000), .pause, 1000)
      session = run(session, .updateTracks(tracks: [.init(trackId: track(1), id: track(1), durationMs: 100_000)], albums: []))
      #expect(session.positionMs == 100_000)
      #expect(run(session, .updateTracks(tracks: [.init(trackId: track(1), id: track(1), durationMs: 100_000)], albums: [])) == session)
      #expect(run(session, .updateTracks(tracks: [.init(trackId: track(7), id: track(8), durationMs: 1)], albums: [])) == session)
    }
  }

  @Suite("older sessions")
  struct OlderSessions {
    @Test("reads a session stored before the tracks before the start were kept behind it")
    func legacySession() {
      // An older server dropped them.
      var legacy = playing(4, startIndex: 1)
      legacy.playedInCycle = []
      let restarted = run(legacy, .previous(), 1000)
      #expect(restarted.positionMs == 0)
      #expect(restarted.anchorAt == 1000)
      let jumped = run(legacy, .playQueueEntry(entryId: legacy.upcoming[1].id))
      #expect(currentTrack(jumped) == 4)
      #expect(trackNumbers(jumped.playedInCycle) == [2, 3])
    }
  }

  @Suite("seek")
  struct Seek {
    @Test("re-anchors at the clamped position")
    func reanchorsClamped() {
      let sought = run(playing(), .seek(positionMs: 50_000), 9000)
      #expect(sought.positionMs == 50_000)
      #expect(sought.anchorAt == 9000)
      #expect(run(playing(), .seek(positionMs: 900_000)).positionMs == 200_000)
    }

    @Test("is ignored without a current entry or while preparing")
    func ignoredWithoutCurrentOrPreparing() {
      let empty = Session.initial
      #expect(run(empty, .seek(positionMs: 10)) == empty)
      let preparing = run(empty, .playTracks(tracks: [seed(1, state: .preparing)], seed: 1))
      #expect(run(preparing, .seek(positionMs: 10)) == preparing)
    }
  }

  @Suite("shuffle")
  struct Shuffle {
    @Test("shuffling then un-shuffling restores collection order")
    func shuffleRoundTrip() {
      var session = playing(12)
      let original = session.upcoming
      session = run(session, .setShuffle(true, seed: 42))
      #expect(trackNumbers(session.upcoming) != trackNumbers(original))
      #expect(session.playOrder == ([session.current!] + original).map(\.id))
      session = run(session, .setShuffle(false, seed: 0))
      #expect(session.upcoming == original)
      #expect(session.playOrder == [])
    }

    @Test("un-shuffling after play next keeps the added entry first")
    func unshuffleAfterPlayNext() {
      var session = run(playing(5), .setShuffle(true, seed: 3))
      session = run(session, .enqueue(tracks: seeds(9), placement: .next))
      session = run(session, .setShuffle(false, seed: 0))
      #expect(trackNumbers(session.manual) == [9])
      #expect(trackNumbers(session.upcoming) == [2, 3, 4, 5])
      #expect(currentTrack(run(session, .next)) == 9)
    }

    @Test("is deterministic for a seed and never returns the input order")
    func deterministicAndNeverInputOrder() {
      let a = run(playing(2), .setShuffle(true, seed: 5))
      #expect(trackNumbers(a.upcoming) == [2])
      let three = run(playing(3), .setShuffle(true, seed: 0))
      #expect(trackNumbers(three.upcoming) == [3, 2])
    }

    @Test("setting the current value is a no-op")
    func currentValueNoOp() {
      let session = playing()
      #expect(run(session, .setShuffle(false, seed: 1)) == session)
    }
  }

  @Suite("queue editing")
  struct QueueEditing {
    private struct Row: Identifiable, Equatable { let id: String }

    @Test("enqueue adds to the songs queued by hand: Play next at their front, Add to queue at their end")
    func enqueuePlacement() {
      var session = playing(3)
      let context = session.upcoming
      session = run(session, .enqueue(tracks: seeds(7), placement: .last))
      session = run(session, .enqueue(tracks: seeds(8, 9), placement: .next))
      session = run(session, .enqueue(tracks: seeds(6), placement: .last))
      #expect(trackNumbers(session.manual) == [8, 9, 7, 6])
      #expect(session.upcoming == context)
      #expect(session.playOrder == [])
    }

    @Test("enqueue leaves playOrder alone while shuffled")
    func enqueueLeavesPlayOrder() {
      var session = run(playing(3), .setShuffle(true, seed: 1))
      let order = session.playOrder
      session = run(session, .enqueue(tracks: seeds(7), placement: .last))
      #expect(session.playOrder == order)
    }

    @Test("playQueueEntry jumps to the entry, putting the ones before it behind, unplayed")
    func playQueueEntryJumps() {
      var session = playing(4)
      session = run(session, .playQueueEntry(entryId: session.upcoming[1].id))
      #expect(currentTrack(session) == 3)
      #expect(trackNumbers(session.upcoming) == [4])
      #expect(trackNumbers(session.history) == [1])
      #expect(trackNumbers(session.playedInCycle) == [1, 2])
      #expect(currentTrack(run(session, .previous(), 1000)) == 2)
    }

    @Test("playQueueEntry keeps the songs queued by hand that it jumps past")
    func playQueueEntryKeepsManual() {
      var session = run(playing(5), .enqueue(tracks: seeds(8, 9), placement: .next))
      session = run(session, .playQueueEntry(entryId: session.upcoming[2].id))
      #expect(currentTrack(session) == 4)
      #expect(trackNumbers(session.manual) == [8, 9])
      #expect(trackNumbers(session.upcoming) == [5])
      #expect(trackNumbers(session.playedInCycle) == [1, 2, 3])
      // One queued by hand is played without skipping anything.
      session = run(session, .playQueueEntry(entryId: session.manual[1].id))
      #expect(currentTrack(session) == 9)
      #expect(session.fromManual == true)
      #expect(trackNumbers(session.manual) == [8])
      #expect(trackNumbers(session.upcoming) == [5])
      #expect(trackNumbers(session.playedInCycle) == [1, 2, 3, 4])
    }

    @Test("playQueueEntry plays from the autoplay queue, skipping the queue and the suggestions before it")
    func playQueueEntryFromAutoplay() {
      var session = run(playing(3), .setAutoplayQueue(seeds(50, 51, 52)))
      session = run(session, .enqueue(tracks: seeds(9), placement: .last))
      session = run(session, .playQueueEntry(entryId: session.autoplayQueue[1].id))
      #expect(currentTrack(session) == 51)
      #expect(trackNumbers(session.autoplayQueue) == [52])
      #expect(trackNumbers(session.manual) == [9])
      #expect(session.upcoming == [])
      #expect(trackNumbers(session.playedInCycle) == [1, 2, 3])
      #expect(run(session, .playQueueEntry(entryId: "missing")) == session)
    }

    @Test("playQueueEntry rewinds to an entry in playedInCycle, matching repeated previous steps while keeping manual")
    func playQueueEntryRewinds() {
      var session = playing(6)
      session = run(session, .next)
      session = run(session, .next)
      session = run(session, .next)
      session = run(session, .enqueue(tracks: seeds(9), placement: .last))
      #expect(currentTrack(session) == 4)
      #expect(trackNumbers(session.playedInCycle) == [1, 2, 3])
      #expect(trackNumbers(session.history) == [1, 2, 3])
      #expect(trackNumbers(session.upcoming) == [5, 6])

      // Rewinding to track 2 returns tracks 3 and 4 to the front of queue and drops 2 and 3 from history.
      let target = session.playedInCycle[1]
      let rewound = run(session, .playQueueEntry(entryId: target.id))
      #expect(currentTrack(rewound) == 2)
      #expect(rewound.playing == true)
      #expect(rewound.fromManual == false)
      #expect(trackNumbers(rewound.playedInCycle) == [1])
      #expect(trackNumbers(rewound.history) == [1])
      #expect(trackNumbers(rewound.manual) == [9])
      #expect(trackNumbers(rewound.upcoming) == [3, 4, 5, 6])

      // Stepping previous twice from the same paused/playing point reaches the same queue and history.
      var stepped = run(session, .previous(restart: false))
      stepped = run(stepped, .previous(restart: false))
      #expect(currentTrack(stepped) == currentTrack(rewound))
      #expect(trackNumbers(stepped.playedInCycle) == trackNumbers(rewound.playedInCycle))
      #expect(trackNumbers(stepped.history) == trackNumbers(rewound.history))
      #expect(trackNumbers(stepped.manual) == trackNumbers(rewound.manual))
      #expect(trackNumbers(stepped.upcoming) == trackNumbers(rewound.upcoming))
    }

    @Test("playQueueEntry rewinding from a manual track puts it back at the front of manual")
    func playQueueEntryRewindsFromManual() {
      var session = playing(5, startIndex: 3)
      session = run(session, .enqueue(tracks: seeds(8, 9), placement: .next))
      session = run(session, .next)
      #expect(currentTrack(session) == 8)
      #expect(session.fromManual == true)
      #expect(trackNumbers(session.playedInCycle) == [1, 2, 3, 4])

      session = run(session, .playQueueEntry(entryId: session.playedInCycle[1].id))
      #expect(currentTrack(session) == 2)
      #expect(session.fromManual == false)
      #expect(trackNumbers(session.playedInCycle) == [1])
      #expect(trackNumbers(session.manual) == [8, 9])
      #expect(trackNumbers(session.upcoming) == [3, 4, 5])
    }

    @Test("playQueueEntry rewinds in shuffled order and keeps playOrder intact")
    func playQueueEntryRewindsShuffled() {
      var session = playing(8, shuffle: true, seed: 7)
      session = run(session, .next)
      session = run(session, .next)
      session = run(session, .next)
      let firstPlayed = session.playedInCycle[0]
      let expectedAfter = Array(session.playedInCycle.dropFirst()) + [session.current!] + session.upcoming
      session = run(session, .playQueueEntry(entryId: firstPlayed.id))
      #expect(session.current?.id == firstPlayed.id)
      #expect(session.playedInCycle == [])
      #expect(session.upcoming.map(\.id) == expectedAfter.map(\.id))
      #expect(session.upcoming.allSatisfy { session.playOrder.contains($0.id) })
    }

    @Test("playQueueEntry ignores unplayable entries in playedInCycle and skips unplayable ones in between")
    func playQueueEntryIgnoresUnplayable() {
      var session = run(.initial, .playTracks(tracks: [seed(1), seed(2, blocked: true), seed(3), seed(4)], startIndex: 3, seed: 1))
      #expect(run(session, .playQueueEntry(entryId: session.playedInCycle[1].id)) == session)
      session = run(session, .playQueueEntry(entryId: session.playedInCycle[0].id))
      #expect(currentTrack(session) == 1)
      #expect(trackNumbers(session.upcoming) == [3, 4])
      #expect(session.playedInCycle == [])
    }

    @Test("queueBehind caps playedInCycle and removes only displayed entries from history")
    func queueBehindCaps() {
      let older = [Row(id: "old-1"), Row(id: "old-2")]
      let cycle = (0..<(previousDisplayLimit + 5)).map { Row(id: "c-\($0)") }
      let (history, previous) = queueBehind(history: older + cycle + [Row(id: "manual-1")], playedInCycle: cycle)
      #expect(previous.count == previousDisplayLimit)
      #expect(previous[0].id == "c-5")
      #expect(previous.last!.id == "c-\(previousDisplayLimit + 4)")
      // Entries in history beyond the displayed cap stay visible under History, as do older and manual entries.
      #expect(history.map(\.id) == ["old-1", "old-2", "c-0", "c-1", "c-2", "c-3", "c-4", "manual-1"])
    }

    @Test("removeFromQueue removes from the queue, playOrder and autoplay queue")
    func removeFromQueue() {
      var session = run(run(playing(4), .setShuffle(true, seed: 2)), .setAutoplayQueue(seeds(50)))
      let victim = session.upcoming[0]
      session = run(session, .removeFromQueue(entryId: victim.id))
      #expect(!session.upcoming.contains(victim))
      #expect(!session.playOrder.contains(victim.id))
      session = run(session, .removeFromQueue(entryId: session.autoplayQueue[0].id))
      #expect(session.autoplayQueue == [])
      #expect(run(session, .removeFromQueue(entryId: "missing")) == session)
      #expect(run(session, .removeFromQueue(entryId: session.current!.id)) == session)
    }

    @Test("removeFromQueue removes individual entries from history and playedInCycle")
    func removeFromQueueHistoryAndPlayedInCycle() {
      // Earlier collection entry in history only, then a collection started from index 2 so
      // tracks 10 and 11 sit in playedInCycle only, and advancing puts track 12 into both.
      var session = playing(2)
      session = run(session, .playTracks(tracks: seeds(10, 11, 12, 13, 14), startIndex: 2, seed: 1))
      session = run(session, .next)
      #expect(trackNumbers(session.history) == [1, 12])
      #expect(trackNumbers(session.playedInCycle) == [10, 11, 12])

      // Removing a history-only entry leaves playedInCycle and queue untouched.
      let beforeHistoryOnly = session
      let historyOnly = session.history[0]
      session = run(session, .removeFromQueue(entryId: historyOnly.id))
      #expect(trackNumbers(session.history) == [12])
      #expect(session.playedInCycle == beforeHistoryOnly.playedInCycle)
      #expect(session.upcoming == beforeHistoryOnly.upcoming)
      #expect(session.manual == beforeHistoryOnly.manual)
      #expect(session.autoplayQueue == beforeHistoryOnly.autoplayQueue)

      // Removing a playedInCycle-only entry leaves history untouched and previous skips past it.
      let beforeCycleOnly = session
      let cycleOnly = session.playedInCycle[1]
      session = run(session, .removeFromQueue(entryId: cycleOnly.id))
      #expect(trackNumbers(session.playedInCycle) == [10, 12])
      #expect(session.history == beforeCycleOnly.history)

      // Removing an entry present in both history and playedInCycle drops it from both lists.
      let both = session.history[0]
      #expect(session.playedInCycle.last == both)
      session = run(session, .removeFromQueue(entryId: both.id))
      #expect(session.history == [])
      #expect(trackNumbers(session.playedInCycle) == [10])
      let behind = queueBehind(history: session.history, playedInCycle: session.playedInCycle)
      #expect(behind.history == [] && behind.previous == session.playedInCycle)
      #expect(currentTrack(run(session, .previous(restart: false))) == 10)
    }

    @Test("removeFromQueue drops removed playedInCycle entries from playOrder without breaking shuffle-off or repeat-all")
    func removeFromQueuePlayedInCyclePlayOrder() {
      var session = playing(6, shuffle: true, seed: 7)
      session = run(session, .next)
      session = run(session, .next)
      let removed = session.playedInCycle[0]
      let keptTrack = Int(session.playedInCycle[1].trackId.suffix(12))!
      let removedTrack = Int(removed.trackId.suffix(12))!
      session = run(session, .removeFromQueue(entryId: removed.id))
      #expect(!session.history.contains(where: { $0.id == removed.id }))
      #expect(!session.playedInCycle.contains(where: { $0.id == removed.id }))
      #expect(!session.playOrder.contains(removed.id))

      let unshuffled = run(session, .setShuffle(false, seed: 0))
      let allUnshuffled = trackNumbers(unshuffled.playedInCycle + [unshuffled.current!] + unshuffled.upcoming)
      #expect(!allUnshuffled.contains(removedTrack))
      #expect(allUnshuffled.contains(keptTrack))
      #expect(allUnshuffled == allUnshuffled.sorted())

      var repeated = run(session, .setRepeat(.all))
      for _ in 0..<(session.upcoming.count + 1) { repeated = run(repeated, .next) }
      #expect(!trackNumbers([repeated.current!] + repeated.upcoming).contains(removedTrack))
    }

    @Test("moveInQueue moves within the queue and clamps the index")
    func moveInQueueClamps() {
      var session = playing(5)
      session = run(session, .moveInQueue(entryId: session.upcoming[0].id, toIndex: 99))
      #expect(trackNumbers(session.upcoming) == [3, 4, 5, 2])
      #expect(run(session, .moveInQueue(entryId: session.upcoming[0].id, toIndex: 0)) == session)
    }

    @Test("moveInQueue while shuffled makes the new order the one shuffle-off restores")
    func moveInQueueWhileShuffled() {
      var session = run(playing(5), .setShuffle(true, seed: 9))
      session = run(session, .moveInQueue(entryId: session.upcoming[3].id, toIndex: 0))
      let order = session.upcoming
      #expect(session.playOrder == ([session.current!] + order).map(\.id))
      #expect(run(session, .setShuffle(false, seed: 0)).upcoming == order)
    }

    @Test("moveInQueue moves within the autoplay queue")
    func moveInQueueAutoplay() {
      var session = run(playing(1), .setAutoplayQueue(seeds(50, 51, 52)))
      session = run(session, .moveInQueue(entryId: session.autoplayQueue[2].id, toIndex: 0))
      #expect(trackNumbers(session.autoplayQueue) == [52, 50, 51])
    }

    @Test("moveInQueue moves entries across manual, queue, and autoplayQueue")
    func moveInQueueAcross() {
      var session = run(playing(4), .setAutoplayQueue(seeds(50, 51)))
      let first = session.upcoming[0]
      session = run(session, .moveInQueue(entryId: first.id, toIndex: 0, toList: .manual))
      #expect(session.manual == [first])
      #expect(trackNumbers(session.upcoming) == [3, 4])
      session = run(session, .moveInQueue(entryId: first.id, toIndex: 1, toList: .queue))
      #expect(session.manual.isEmpty)
      #expect(trackNumbers(session.upcoming) == [3, 2, 4])
      session = run(session, .moveInQueue(entryId: session.upcoming[2].id, toIndex: 99, toList: .manual))
      session = run(session, .moveInQueue(entryId: session.upcoming[0].id, toIndex: 1, toList: .manual))
      #expect(trackNumbers(session.manual) == [4, 3])
      let suggestions = session.autoplayQueue
      session = run(session, .moveInQueue(entryId: suggestions[0].id, toIndex: 1, toList: .manual))
      session = run(session, .moveInQueue(entryId: suggestions[1].id, toIndex: 0, toList: .queue))
      #expect(trackNumbers(session.manual) == [4, 50, 3])
      #expect(trackNumbers(session.upcoming) == [51, 2])
      #expect(session.autoplayQueue.isEmpty)
      session = run(session, .moveInQueue(entryId: session.manual[0].id, toIndex: 0, toList: .autoplayQueue))
      session = run(session, .moveInQueue(entryId: session.upcoming[1].id, toIndex: 99, toList: .autoplayQueue))
      #expect(trackNumbers(session.autoplayQueue) == [4, 2])
      // The same list, named, is a move within it.
      let same = run(session, .moveInQueue(entryId: session.manual[1].id, toIndex: 0, toList: .manual))
      #expect(trackNumbers(same.manual) == [3, 50])
      #expect(run(same, .moveInQueue(entryId: same.manual[0].id, toIndex: 0, toList: .manual)) == same)
      #expect(run(session, .moveInQueue(entryId: "missing", toIndex: 0, toList: .manual)) == session)
      #expect(run(session, .moveInQueue(entryId: session.current!.id, toIndex: 0, toList: .manual)) == session)
    }

    @Test("moveInQueue across lists keeps playOrder intact across shuffle off and on")
    func moveInQueueAcrossShuffled() {
      var session = run(playing(6), .setShuffle(true, seed: 9))
      session = run(session, .enqueue(tracks: seeds(20), placement: .last))
      session = run(session, .setAutoplayQueue(seeds(50, 51)))
      let pulled = session.upcoming[1]
      var order = session.playOrder.filter { $0 != pulled.id }
      session = run(session, .moveInQueue(entryId: pulled.id, toIndex: 0, toList: .manual))
      #expect(session.playOrder == order)
      let pushed = session.upcoming[0]
      order = order.filter { $0 != pushed.id }
      session = run(session, .moveInQueue(entryId: pushed.id, toIndex: 0, toList: .autoplayQueue))
      #expect(session.playOrder == order)
      session = run(session, .moveInQueue(entryId: session.manual[1].id, toIndex: 1, toList: .queue))
      #expect(session.playOrder == ([session.current!] + session.upcoming).map(\.id))
      session = run(session, .moveInQueue(entryId: session.autoplayQueue[1].id, toIndex: 0, toList: .queue))
      #expect(session.playOrder == ([session.current!] + session.upcoming).map(\.id))
      let off = run(session, .setShuffle(false, seed: 0))
      #expect(off.upcoming == session.upcoming && off.playOrder.isEmpty)
    }

    @Test("moveInQueue respects QUEUE_LIMIT across autoplayQueue while allowing manual and queue moves at the limit")
    func moveInQueueAcrossLimit() {
      let many = { (count: Int) in (0..<count).map { seed($0 + 1) } }
      var session = run(playing(1), .playTracks(tracks: many(commandTrackLimit), seed: 1))
      session = run(session, .enqueue(tracks: many(queueLimit - commandTrackLimit), placement: .last))
      session = run(session, .enqueue(tracks: seeds(99_000), placement: .last))
      session = run(session, .setAutoplayQueue(seeds(99_001)))
      let down = run(session, .moveInQueue(entryId: session.manual[0].id, toIndex: 0, toList: .queue))
      #expect(down.upcoming[0] == session.manual[0] && queuedCount(down.queue) == queueLimit)
      for list in [QueueMoveList.manual, .queue] {
        #expect(run(session, .moveInQueue(entryId: session.autoplayQueue[0].id, toIndex: 0, toList: list)) == session)
      }
      let full = run(playing(3), .setAutoplayQueue(many(queueLimit)))
      #expect(run(full, .moveInQueue(entryId: full.upcoming[0].id, toIndex: 0, toList: .autoplayQueue)) == full)
    }

    @Test("enqueue changes nothing once the queue would grow past QUEUE_LIMIT, counting both lists")
    func enqueueQueueLimit() {
      let many = { (count: Int) in (0..<count).map { seed($0 + 1) } }
      var session = run(playing(1), .playTracks(tracks: many(commandTrackLimit), seed: 1))
      session = run(session, .enqueue(tracks: many(queueLimit - commandTrackLimit), placement: .next))
      #expect(session.manual.count + session.upcoming.count == queueLimit - 1)
      let full = run(session, .enqueue(tracks: seeds(7), placement: .last))
      #expect(full.manual.count + full.upcoming.count == queueLimit)
      #expect(run(full, .enqueue(tracks: seeds(8), placement: .last)) == full)
      #expect(run(full, .enqueue(tracks: seeds(8), placement: .next)) == full)
      // Refused as a whole, never cut short.
      #expect(run(session, .enqueue(tracks: seeds(8, 9), placement: .last)) == session)
      let shuffled = run(session, .setShuffle(true, seed: 3))
      #expect(run(shuffled, .enqueue(tracks: seeds(8, 9), placement: .next)) == shuffled)
    }

    @Test("playTracks and setAutoplayQueue never hold more than QUEUE_LIMIT entries")
    func playTracksAndAutoplayQueueLimit() {
      let many = { (count: Int) in (0..<count).map { seed($0 + 1) } }
      #expect(commandTrackLimit <= queueLimit)
      let replaced = run(playing(1), .playTracks(tracks: many(commandTrackLimit), seed: 1))
      #expect(replaced.upcoming.count == commandTrackLimit - 1)
      #expect(run(replaced, .playTracks(tracks: many(commandTrackLimit + 1), seed: 1)) == replaced)
      let suggested = run(playing(1), .setAutoplayQueue(many(queueLimit + 5)))
      #expect(suggested.autoplayQueue.count == queueLimit)
      #expect(currentTrack(suggested) == 1)
    }

    @Test("clearQueue empties the songs queued by hand only; clearHistory the history")
    func clearQueueAndHistory() {
      var session = run(run(playing(3), .next), .enqueue(tracks: seeds(8), placement: .last))
      #expect(run(playing(3), .clearQueue).upcoming.count == 2)
      session = run(session, .clearQueue)
      #expect(session.manual == [])
      #expect(trackNumbers(session.upcoming) == [3])
      #expect(run(session, .clearQueue) == session)
      session = run(session, .clearHistory)
      #expect(session.history == [])
      #expect(run(session, .clearHistory) == session)
    }
  }

  @Suite("songs queued by hand")
  struct SongsQueuedByHand {
    @Test("play before the rest of the context, and playTracks keeps them after the song it starts")
    func playBeforeContext() {
      var session = run(playing(3), .enqueue(tracks: seeds(8, 9), placement: .last))
      session = run(session, .next)
      #expect(currentTrack(session) == 8)
      #expect(session.fromManual == true)
      session = run(session, .playTracks(tracks: seeds(20, 21, 22), startIndex: 1, seed: 1, context: PlaybackContext(type: .album, id: "b", title: "B")))
      #expect(currentTrack(session) == 21)
      #expect(session.fromManual == false)
      #expect(trackNumbers(session.manual) == [9])
      #expect(trackNumbers(session.upcoming) == [22])
      // The song queued by hand that played was heard, not part of the new context.
      #expect(trackNumbers(session.playedInCycle) == [20])
      var order: [Int] = []
      for _ in 0..<2 {
        session = run(session, .next)
        order.append(currentTrack(session)!)
      }
      #expect(order == [9, 22])
    }

    @Test("never go behind the current entry, so repeat all and previous leave them out")
    func neverGoBehind() {
      var session = run(playing(2), .enqueue(tracks: seeds(8), placement: .last))
      session = run(session, .setRepeat(.all))
      session = run(session, .next)
      #expect(currentTrack(session) == 8)
      session = run(session, .next)
      #expect(currentTrack(session) == 2)
      #expect(trackNumbers(session.playedInCycle) == [1])
      #expect(trackNumbers(session.history) == [1, 8])
      session = run(session, .next)
      #expect(currentTrack(session) == 1)
      #expect(trackNumbers(session.upcoming) == [2])
    }

    @Test("previous puts one queued by hand back at the front of them")
    func previousPutsBack() {
      var session = run(playing(3), .enqueue(tracks: seeds(8, 9), placement: .last))
      session = run(session, .next)
      session = run(session, .previous(), 1000)
      #expect(currentTrack(session) == 1)
      #expect(session.fromManual == false)
      #expect(trackNumbers(session.manual) == [8, 9])
      #expect(trackNumbers(session.upcoming) == [2, 3])
    }

    @Test("are taken out and moved within their own list")
    func takenOutAndMoved() {
      var session = run(playing(3), .enqueue(tracks: seeds(7, 8, 9), placement: .last))
      let context = session.upcoming
      session = run(session, .moveInQueue(entryId: session.manual[2].id, toIndex: 0))
      #expect(trackNumbers(session.manual) == [9, 7, 8])
      #expect(session.upcoming == context)
      session = run(session, .removeFromQueue(entryId: session.manual[1].id))
      #expect(trackNumbers(session.manual) == [9, 8])
      #expect(session.upcoming == context)
    }

    @Test("count toward the end-of-queue sleep timer")
    func countTowardSleepTimer() {
      var session = run(playing(1), .enqueue(tracks: seeds(8), placement: .last))
      session = run(session, .setSleepTimer(.queue))
      let ended = run(session, .trackEnded(entryId: session.current!.id))
      #expect(currentTrack(ended) == 8)
      #expect(ended.playing == true)
      #expect(sleepRemainingMs(session, now: 0) == 400_000)
    }
  }

  @Suite("continueFrom")
  struct ContinueFrom {
    private let albumContext = PlaybackContext(type: .album, id: "album-b", title: "B")

    @Test("makes the list the context around the song playing, without touching playback")
    func makesListTheContext() {
      var session = run(playing(3, context: PlaybackContext(type: .liked, id: nil, title: nil)), .enqueue(tracks: seeds(9), placement: .last))
      session = run(session, .setAutoplayQueue(seeds(50)))
      session = run(session, .seek(positionMs: 30_000), 2000)
      let current = session.current!
      let next = run(session, .continueFrom(tracks: seeds(20, 1, 21, 22), index: 1, seed: 1, context: albumContext), 3000)
      #expect(next.current == current)
      #expect(next.playing == true)
      #expect(next.positionMs == 30_000)
      #expect(next.anchorAt == 2000)
      #expect(next.context == albumContext)
      #expect(next.fromManual == false)
      #expect(trackNumbers(next.upcoming) == [21, 22])
      #expect(trackNumbers(next.playedInCycle) == [20])
      #expect(trackNumbers(next.manual) == [9])
      #expect(next.autoplayQueue == [])
      #expect(next.history == session.history)
      let ids = ([next.current!] + next.manual + next.upcoming + next.playedInCycle).map(\.id)
      #expect(Set(ids).count == ids.count)
      // What was queued by hand still plays first, then the new context.
      #expect(currentTrack(run(next, .next)) == 9)
      #expect(currentTrack(run(run(next, .next), .next)) == 21)
    }

    @Test("while shuffled, queues the rest of the list in a new order")
    func whileShuffled() {
      let session = playing(3, shuffle: true, seed: 4)
      let at = currentTrack(session)!
      let tracks = seeds(20, at, 21, 22, 23)
      let next = run(session, .continueFrom(tracks: tracks, index: 1, seed: 7, context: albumContext))
      #expect(next.current == session.current)
      #expect(trackNumbers(next.upcoming).sorted() == [20, 21, 22, 23])
      #expect(next.playedInCycle == [])
      #expect(next.playOrder.count == 5)
      #expect(next.playOrder[1] == session.current!.id)
      let unshuffled = run(next, .setShuffle(false, seed: 0))
      #expect(trackNumbers(unshuffled.upcoming) == [21, 22, 23])
      #expect(trackNumbers(unshuffled.playedInCycle) == [20])
    }

    @Test("takes over from a song queued by hand, which then belongs to the list")
    func takesOverFromManual() {
      var session = run(playing(2), .enqueue(tracks: seeds(9), placement: .last))
      session = run(session, .next)
      #expect(session.fromManual == true)
      session = run(session, .continueFrom(tracks: seeds(8, 9, 10), index: 1, seed: 1, context: albumContext))
      #expect(session.fromManual == false)
      #expect(trackNumbers(session.upcoming) == [10])
      #expect(currentTrack(run(session, .previous(), 1000)) == 8)
    }

    @Test("changes nothing unless the row is the song playing")
    func changesNothingUnlessPlaying() {
      let session = playing(3)
      #expect(run(session, .continueFrom(tracks: seeds(20, 21), index: 1, seed: 1, context: albumContext)) == session)
      #expect(run(session, .continueFrom(tracks: seeds(1), index: 3, seed: 1, context: albumContext)) == session)
      let empty = Session.initial
      #expect(run(empty, .continueFrom(tracks: seeds(1), index: 0, seed: 1, context: albumContext)) == empty)
    }
  }

  @Suite("settings")
  struct Settings {
    @Test("repeat, autoplay and volume")
    func repeatAutoplayVolume() {
      var session = Session.initial
      session = run(session, .setRepeat(.all))
      session = run(session, .setAutoplay(false))
      session = run(session, .setVolume(deviceId: "phone", value: 0.5))
      #expect(session.repeat == .all)
      #expect(session.autoplay == false)
      #expect(session.volumes == ["phone": 0.5])
      #expect(run(session, .setRepeat(.all)) == session)
      #expect(run(session, .setVolume(deviceId: "phone", value: 0.5)) == session)
      #expect(run(session, .setVolume(deviceId: "phone", value: 2)) == session)
    }
  }

  @Suite("on-demand entries")
  struct OnDemandEntries {
    private func preparing() -> Session {
      run(.initial, .playTracks(tracks: [seed(1, state: .preparing), seed(2), seed(1, state: .preparing), seed(3)], seed: 1), 0)
    }

    @Test("ready un-stalls the current entry and updates every entry of the track")
    func readyUnstalls() {
      let session = run(preparing(), .setEntryState(trackId: track(1), state: .ready), 5000)
      #expect(session.stalled == false)
      #expect(session.positionMs == 0)
      #expect(session.anchorAt == 5000)
      #expect(session.playing == true)
      #expect(session.current!.state == .ready)
      #expect(session.upcoming[1].state == .ready)
      #expect(positionAt(session, 6000) == 1000)
    }

    @Test("failed on the current entry advances to the next playable entry")
    func failedAdvances() {
      var session = preparing()
      session = run(session, .setEntryState(trackId: track(1), state: .failed), 5000)
      #expect(currentTrack(session) == 2)
      #expect(session.history == [])
      session = run(session, .next)
      #expect(currentTrack(session) == 3)
      #expect(session.upcoming == [])
    }

    @Test("failed with nothing playable left pauses on the failed entry")
    func failedWithNothingLeft() {
      var session = run(.initial, .playTracks(tracks: [seed(1, state: .preparing)], seed: 1), 0)
      session = run(session, .setAutoplay(false))
      session = run(session, .setEntryState(trackId: track(1), state: .failed))
      #expect(session.playing == false)
      #expect(session.stalled == false)
      #expect(session.positionMs == 0)
      #expect(session.current?.state == .failed)
      #expect(run(session, .previous()).positionMs == 0)
    }

    @Test("playQueueEntry refuses a failed entry, previous skips failed history")
    func refusesFailed() {
      var session = run(playing(3), .next)
      session = run(session, .setEntryState(trackId: track(3), state: .failed))
      #expect(run(session, .playQueueEntry(entryId: session.upcoming[0].id)) == session)
      session = run(session, .setEntryState(trackId: track(1), state: .failed))
      #expect(currentTrack(run(session, .previous(), 1000)) == 2)
    }

    @Test("failed leaves a ready current entry playing and fails its other entries")
    func failedLeavesReadyCurrent() {
      var session = run(preparing(), .setEntryState(trackId: track(1), state: .ready), 5000)
      session = run(session, .setEntryState(trackId: track(1), state: .failed), 6000)
      #expect(session.playing == true)
      #expect(session.current?.trackId == track(1))
      #expect(session.current?.state == .ready)
      #expect(positionAt(session, 7000) == 2000)
      #expect(session.upcoming[1].trackId == track(1))
      #expect(session.upcoming[1].state == .failed)
    }

    @Test("unknown track is a no-op")
    func unknownTrack() {
      let session = playing()
      #expect(run(session, .setEntryState(trackId: track(77), state: .ready)) == session)
    }
  }

  @Suite("syncPosition")
  struct SyncPosition {
    @Test("re-anchors at the reported position")
    func reanchors() {
      let session = playing()
      let synced = run(session, .syncPosition(entryId: session.current!.id, positionMs: 4000, stalled: true), 5000)
      #expect(synced.positionMs == 4000)
      #expect(synced.anchorAt == 5000)
      #expect(synced.stalled == true)
      #expect(run(session, .syncPosition(entryId: "other", positionMs: 4000, stalled: false)) == session)
    }
  }

  @Suite("split, join and queueChanged")
  struct SplitJoinQueueChanged {
    @Test("round-trips and detects queue changes")
    func roundTrips() throws {
      let session = playing()
      let state = try JSONDecoder().decode(SessionState.self, from: JSONEncoder().encode(session.state))
      let queue = try JSONDecoder().decode(SessionQueue.self, from: JSONEncoder().encode(session.queue))
      #expect(state == session.state)
      #expect(queue == session.queue)
      #expect(Session(state: state, queue: queue) == session)
      #expect(queueChanged(session, run(session, .pause)) == false)
      #expect(queueChanged(session, run(session, .next)) == true)
      #expect(queueChanged(session, run(session, .setEntryState(trackId: track(1), state: .ready))) == false)
    }
  }
}

/// Mulberry32: a small deterministic PRNG, bit for bit the TypeScript one.
private final class PRNG {
  private var state: UInt32

  init(_ seed: Int) { state = UInt32(truncatingIfNeeded: seed) }

  func next() -> Double {
    state = state &+ 0x6d2b_79f5
    var t = (state ^ (state >> 15)) &* (1 | state)
    t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
    return Double(t ^ (t >> 14)) / 4_294_967_296
  }
}

@Suite("reduceSession under random commands")
struct RandomCommandTests {
  private func randomCommand(_ random: PRNG, _ session: Session) -> AnySessionCommand {
    func pick<T>(_ items: [T]) -> T { items[Int((random.next() * Double(items.count)).rounded(.down))] }
    func int(_ max: Int) -> Int { Int((random.next() * Double(max)).rounded(.down)) }
    func someSeeds() -> [QueueSeed] {
      (0..<(1 + int(6))).map { _ in
        let n = 1 + int(12)
        let state: QueueEntryState = random.next() < 0.2 ? .preparing : .ready
        let durationMs = random.next() < 0.1 ? 0 : 1000 + int(300_000)
        let blocked: Bool? = random.next() < 0.15 ? true : nil
        return seed(n, durationMs: durationMs, state: state, blocked: blocked)
      }
    }
    let entryIds = (session.upcoming + session.autoplayQueue + session.playedInCycle + (session.current.map { [$0] } ?? [])).map(\.id)
    func anEntry() -> String { !entryIds.isEmpty && random.next() < 0.9 ? pick(entryIds) : "missing" }
    func device() -> String { pick(["phone", "web", "tv"]) }
    let commands: [() -> AnySessionCommand] = [
      { .client(.play()) },
      { .client(.pause) },
      { .client(.next) },
      { .client(.previous()) },
      { .client(.seek(positionMs: Double(int(400_000)))) },
      { .client(.setShuffle(random.next() < 0.5, seed: int(1_000_000_000))) },
      { .client(.setRepeat(pick([.off, .all, .one]))) },
      { .client(.setAutoplay(random.next() < 0.5)) },
      {
        let tracks = someSeeds()
        let shuffleSeed = int(1_000_000_000)
        let shuffle = random.next() < 0.5
        let startIndex = random.next() < 0.5 ? int(8) : nil
        return .client(.playTracks(tracks: tracks, startIndex: startIndex, shuffle: shuffle, seed: shuffleSeed))
      },
      { .client(.enqueue(tracks: someSeeds(), placement: pick([.next, .last]))) },
      { .client(.playQueueEntry(entryId: anEntry())) },
      { .client(.removeFromQueue(entryId: anEntry())) },
      { .client(.moveInQueue(entryId: anEntry(), toIndex: int(10), toList: random.next() < 0.6 ? pick(QueueMoveList.allCases) : nil)) },
      { .client(.clearQueue) },
      { .client(.clearHistory) },
      {
        let deviceId = device()
        let play: Bool? = random.next() < 0.5 ? random.next() < 0.5 : nil
        return .client(.transfer(deviceId: deviceId, play: play))
      },
      { .client(.setVolume(deviceId: device(), value: random.next())) },
      { .client(.trackEnded(entryId: anEntry())) },
      { .server(.setEntryState(trackId: track(1 + int(12)), state: pick([.ready, .preparing, .failed]))) },
      { .server(.setBlockedTracks(trackIds: [track(1 + int(12))], blocked: random.next() < 0.5)) },
      { .server(.setAutoplayQueue(random.next() < 0.2 ? [] : someSeeds())) },
      { .server(.deviceLost(deviceId: device())) },
      {
        let entryId = anEntry()
        let positionMs = Double(int(400_000))
        return .server(.syncPosition(entryId: entryId, positionMs: positionMs, stalled: random.next() < 0.3))
      },
      {
        let trackId = track(1 + int(12))
        let id = track(1 + int(12))
        return .server(.updateTracks(tracks: [.init(trackId: trackId, id: id, durationMs: int(400_000))], albums: []))
      },
      {
        let timers: [SleepTimerRequest?] = [nil, .time(durationMs: 1 + int(60_000)), .track, .queue]
        return .client(.setSleepTimer(pick(timers)))
      },
      { .server(.endSleepTimer) },
    ]
    return pick(commands)()
  }

  /// The TypeScript also checks both halves against the contract's zod schemas; Swift's types hold them.
  private func invariantViolations(_ session: Session) -> [String] {
    var problems: [String] = []
    let ids = ((session.current.map { [$0] } ?? []) + session.upcoming + session.autoplayQueue + session.history).map(\.id)
    if Set(ids).count != ids.count { problems.append("duplicate entry ids") }
    let queueIds = session.upcoming.map(\.id)
    if session.shuffle {
      let order = Set(session.playOrder)
      if order.count != session.playOrder.count { problems.append("playOrder repeats an id") }
      if !queueIds.allSatisfy({ order.contains($0) }) { problems.append("playOrder misses a queued entry") }
    } else if !session.playOrder.isEmpty {
      problems.append("playOrder set without shuffle")
    }
    if session.current?.state == .preparing && (!session.stalled || session.positionMs != 0) { problems.append("preparing but not stalled at 0") }
    if let current = session.current, current.durationMs > 0, session.positionMs > Double(current.durationMs) { problems.append("position past the end") }
    if session.playing && (session.current == nil || session.current!.state == .failed || session.current!.blocked == true) { problems.append("playing nothing") }
    if session.playing && session.activeDeviceId == nil { problems.append("playing without an active device") }
    if session.history.count > historyLimit { problems.append("history too long") }
    if session.playedInCycle.count > cycleLimit { problems.append("cycle too long") }
    if let current = session.current, session.playedInCycle.contains(where: { $0.id == current.id }) { problems.append("current entry behind itself") }
    if session.current?.skipped != nil { problems.append("skipped leaked onto current") }
    if session.manual.contains(where: { $0.skipped != nil }) { problems.append("skipped leaked onto manual") }
    if session.upcoming.contains(where: { $0.skipped != nil }) { problems.append("skipped leaked onto queue") }
    if session.history.contains(where: { $0.skipped != nil }) { problems.append("skipped leaked onto history") }
    if session.autoplayQueue.contains(where: { $0.skipped != nil }) { problems.append("skipped leaked onto autoplayQueue") }
    let historyIds = Set(session.history.map(\.id))
    if session.playedInCycle.contains(where: { $0.skipped == true && historyIds.contains($0.id) }) { problems.append("skipped entry also in history") }
    return problems
  }

  @Test("never produces an invalid state")
  func neverInvalid() {
    for run in 0..<200 {
      let random = PRNG(run + 1)
      var session = Session.initial
      var now: Double = 0
      for step in 0..<150 {
        let command = randomCommand(random, session)
        now += (random.next() * 20_000).rounded(.down)
        let deviceId = random.next() < 0.5 ? "phone" : "web"
        let next = reduceSession(session, SessionInput(command: command, now: now, commandId: "r\(run)s\(step)", deviceId: deviceId))
        let problems = invariantViolations(next)
        if !problems.isEmpty {
          Issue.record("run \(run), step \(step), \(command): \(problems.joined(separator: ", "))")
          return
        }
        if next == session { #expect(queueChanged(session, next) == false) }
        session = next
      }
    }
  }

  @Test("is deterministic")
  func deterministic() {
    func play() -> Session {
      let random = PRNG(99)
      var session = Session.initial
      for step in 0..<200 {
        session = reduceSession(session, SessionInput(command: randomCommand(random, session), now: Double(step * 1000), commandId: "d\(step)", deviceId: "phone"))
      }
      return session
    }
    #expect(play() == play())
  }

  @Test("skips blocked entries in queue and autoplay, refuses jumping to them, and skips current when blocked")
  func skipsBlocked() {
    let start = reduceSession(.initial, SessionInput(
      .playTracks(tracks: [seed(1, blocked: true), seed(2), seed(3, blocked: true), seed(4)], seed: 1),
      now: 1000, commandId: "c1", deviceId: "web"
    ))
    #expect(start.current?.trackId == track(2))
    #expect(start.upcoming.map(\.trackId) == [track(3), track(4)])
    #expect(start.upcoming.map(\.blocked) == [true, nil])
    // Cannot jump directly to a blocked entry.
    #expect(reduceSession(start, SessionInput(.playQueueEntry(entryId: start.upcoming[0].id), now: 2000, commandId: "c2")) == start)
    // Advancing skips the blocked entry and lands on track 4.
    let next = reduceSession(start, SessionInput(.next, now: 3000, commandId: "c3"))
    #expect(next.current?.trackId == track(4))
    // Autoplay keeps blocked songs in autoplayQueue and skips them when advancing.
    let withAutoplay = reduceSession(next, SessionInput(.setAutoplayQueue([seed(5, blocked: true), seed(6)]), now: 4000, commandId: "c4"))
    #expect(withAutoplay.autoplayQueue.first?.blocked == true)
    // Appending keeps existing head entries and ids intact.
    let appendedAutoplay = reduceSession(withAutoplay, SessionInput(.appendAutoplayQueue([seed(7)]), now: 4500, commandId: "c4b"))
    #expect(Array(appendedAutoplay.autoplayQueue.prefix(2)) == withAutoplay.autoplayQueue)
    #expect(appendedAutoplay.autoplayQueue.last?.trackId == track(7))
    #expect(appendedAutoplay.autoplayQueue.last?.autoplay == true)
    #expect(reduceSession(appendedAutoplay, SessionInput(.appendAutoplayQueue([]), now: 4600, commandId: "c4c")) == appendedAutoplay)
    let afterAutoplay = reduceSession(withAutoplay, SessionInput(.trackEnded(entryId: withAutoplay.current!.id), now: 5000, commandId: "c5", deviceId: "web"))
    #expect(afterAutoplay.current?.trackId == track(6))
    // Blocking the currently playing track advances past it (or pauses when nothing playable remains).
    let blockedCurrent = reduceSession(withAutoplay, SessionInput(.setBlockedTracks(trackIds: [track(4)], blocked: true), now: 6000, commandId: "c6"))
    #expect(blockedCurrent.current?.trackId == track(6))
    #expect(blockedCurrent.playing == true)
    // Unblocking restores entries in place.
    let unblocked = reduceSession(start, SessionInput(.setBlockedTracks(trackIds: [track(3)], blocked: false), now: 7000, commandId: "c7"))
    #expect(unblocked.upcoming.first?.blocked == nil)
  }

  @Test("shuffle then un-shuffle restores collection order from any queue")
  func shuffleRoundTripAnyQueue() {
    for run in 0..<100 {
      let random = PRNG(1000 + run)
      let count = 2 + Int((random.next() * 40).rounded(.down))
      var session = playing(count)
      session = reduceSession(session, SessionInput(.enqueue(tracks: seeds(70, 71), placement: .last), now: 1, commandId: "e\(run)"))
      let original = session.upcoming
      session = reduceSession(session, SessionInput(.setShuffle(true, seed: Int((random.next() * 1e9).rounded(.down))), now: 2, commandId: "s\(run)"))
      session = reduceSession(session, SessionInput(.setShuffle(false, seed: 0), now: 3, commandId: "u\(run)"))
      #expect(session.upcoming == original)
    }
  }
}
