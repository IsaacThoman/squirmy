import Foundation
import Synchronization
import Testing
@testable import SquirmyKit

// Ported from `packages/client-core/src/session/sleep.test.ts`.

private func track(_ n: Int) -> String { "00000000-0000-4000-8000-" + String(format: "%012d", n) }
private func seed(_ n: Int, durationMs: Int = 200_000) -> QueueSeed {
  QueueSeed(trackId: track(n), albumId: nil, durationMs: durationMs)
}
private let minute = 60_000

private let serial = Atomic<Int>(0)

private func run(_ session: Session, _ command: AnySessionCommand, _ now: Double, _ deviceId: String = "phone") -> Session {
  let n = serial.add(1, ordering: .relaxed).newValue
  return reduceSession(session, SessionInput(command: command, now: now, commandId: "s\(n)", deviceId: deviceId))
}

private func run(_ session: Session, _ command: SessionCommand, _ now: Double, _ deviceId: String = "phone") -> Session {
  run(session, .client(command), now, deviceId)
}

private func run(_ session: Session, _ command: ServerSessionCommand, _ now: Double, _ deviceId: String = "phone") -> Session {
  run(session, .server(command), now, deviceId)
}

/// Tracks 1..count playing on `phone` from t=0.
private func playing(_ count: Int = 3) -> Session {
  run(.initial, .playTracks(tracks: (0..<count).map { seed($0 + 1) }, seed: 1), 0)
}

private func currentTrack(_ session: Session) -> Int? { session.current.map { Int($0.trackId.suffix(12))! } }

@Suite("sleep timer in the reducer")
struct SleepTimerReducerTests {
  @Test("sets a timer that ends its length after the command, and replaces or clears it")
  func setsReplacesClears() {
    var session = run(playing(), .setSleepTimer(.time(durationMs: 30 * minute)), 5000)
    #expect(session.sleepTimer == .time(endsAt: Double(5000 + 30 * minute), durationMs: 30 * minute))
    session = run(session, .setSleepTimer(.track), 6000)
    #expect(session.sleepTimer == .track)
    #expect(run(session, .setSleepTimer(.track), 7000) == session)
    session = run(session, .setSleepTimer(nil), 8000)
    #expect(session.sleepTimer == nil)
    #expect(run(session, .setSleepTimer(nil), 9000) == session)
  }

  @Test("refuses lengths it does not take")
  func refusesLengths() {
    let session = playing()
    #expect(run(session, .setSleepTimer(.time(durationMs: 0)), 0) == session)
    #expect(run(session, .setSleepTimer(.time(durationMs: 25 * 60 * minute)), 0) == session)
  }

  @Test("pauses where playback is and clears the timer when a time timer ends, not before")
  func pausesWhenTimeEnds() {
    let session = run(playing(), .setSleepTimer(.time(durationMs: minute)), 1000)
    #expect(run(session, .endSleepTimer, Double(1000 + minute - 1)) == session)
    let ended = run(session, .endSleepTimer, Double(1000 + minute))
    #expect(ended.playing == false)
    #expect(ended.positionMs == Double(1000 + minute))
    #expect(ended.anchorAt == Double(1000 + minute))
    #expect(ended.sleepTimer == nil)
    #expect(currentTrack(ended) == 1)
  }

  @Test("clears an ended time timer while paused without moving anything")
  func clearsWhilePaused() {
    var session = run(playing(), .setSleepTimer(.time(durationMs: minute)), 0)
    session = run(session, .pause, 10_000)
    let ended = run(session, .endSleepTimer, Double(2 * minute))
    #expect(ended.playing == false)
    #expect(ended.positionMs == 10_000)
    #expect(ended.anchorAt == 10_000)
    #expect(ended.sleepTimer == nil)
  }

  @Test("ignores endSleepTimer without a time timer")
  func ignoresEndWithoutTimeTimer() {
    let session = run(playing(), .setSleepTimer(.track), 0)
    #expect(run(session, .endSleepTimer, Double(10 * minute)) == session)
    let plain = playing()
    #expect(run(plain, .endSleepTimer, Double(10 * minute)) == plain)
  }

  @Test("at the end of the song, moves on to the next one paused and clears the timer")
  func endOfSong() {
    var session = run(playing(), .setSleepTimer(.track), 0)
    // Skipping keeps it: it stops at the end of whatever song plays.
    session = run(session, .next, 1000)
    #expect(session.sleepTimer == .track)
    let ended = run(session, .trackEnded(entryId: session.current!.id), 201_000)
    #expect(currentTrack(ended) == 3)
    #expect(ended.playing == false)
    #expect(ended.positionMs == 0)
    #expect(ended.sleepTimer == nil)
  }

  @Test("at the end of the song, wins over repeat one")
  func endOfSongWinsOverRepeatOne() {
    var session = run(playing(), .setRepeat(.one), 0)
    session = run(session, .setSleepTimer(.track), 0)
    let ended = run(session, .trackEnded(entryId: session.current!.id), 200_000)
    #expect(currentTrack(ended) == 1)
    #expect(ended.playing == false)
    #expect(ended.positionMs == 0)
    #expect(ended.sleepTimer == nil)
  }

  @Test("at the end of the queue, plays the queue through and stops before autoplay or repeat would go on")
  func endOfQueue() {
    var session = run(playing(2), .setSleepTimer(.queue), 0)
    session = run(session, .setAutoplayQueue([seed(9)]), 0)
    session = run(session, .trackEnded(entryId: session.current!.id), 200_000)
    #expect(currentTrack(session) == 2)
    #expect(session.playing == true)
    #expect(session.sleepTimer == .queue)
    let ended = run(session, .trackEnded(entryId: session.current!.id), 400_000)
    #expect(currentTrack(ended) == 9)
    #expect(ended.playing == false)
    #expect(ended.positionMs == 0)
    #expect(ended.sleepTimer == nil)

    let repeating = run(run(playing(2), .setRepeat(.all), 0), .setSleepTimer(.queue), 0)
    let last = run(repeating, .trackEnded(entryId: repeating.current!.id), 200_000)
    #expect(run(last, .trackEnded(entryId: last.current!.id), 400_000).playing == false)
  }

  @Test("at the end of the queue with nothing after it, stops at the end as playback would")
  func endOfQueueWithNothingAfter() {
    var session = run(playing(1), .setAutoplay(false), 0)
    session = run(session, .setSleepTimer(.queue), 0)
    let ended = run(session, .trackEnded(entryId: session.current!.id), 200_000)
    #expect(ended.playing == false)
    #expect(ended.positionMs == 200_000)
    #expect(ended.sleepTimer == nil)
  }

  @Test("keeps the timer through a transfer, a pause and a new queue")
  func keepsTimer() {
    var session = run(playing(), .setSleepTimer(.time(durationMs: minute)), 0)
    let timer = session.sleepTimer
    session = run(session, .transfer(deviceId: "tv"), 1000)
    session = run(session, .pause, 2000)
    session = run(session, .playTracks(tracks: [seed(5)], seed: 1), 3000)
    #expect(session.sleepTimer == timer)
  }
}

@Suite("sleep timer arithmetic")
struct SleepTimerArithmeticTests {
  @Test("counts a time timer down to its end")
  func countsTimeTimer() {
    let session = run(playing(), .setSleepTimer(.time(durationMs: 5 * minute)), 0)
    #expect(sleepRemainingMs(session, now: 60_000) == Double(4 * minute))
    #expect(sleepRemainingMs(session, now: Double(10 * minute)) == 0)
    #expect(sleepRemainingMs(playing(), now: 0) == nil)
  }

  @Test("counts the end of the song from the position, the engine’s when given")
  func countsEndOfSong() {
    let session = run(playing(), .setSleepTimer(.track), 0)
    #expect(sleepRemainingMs(session, now: 50_000) == 150_000)
    #expect(sleepRemainingMs(session, now: 50_000, positionMs: 60_000) == 140_000)
    let unknown = run(.initial, .playTracks(tracks: [seed(1, durationMs: 0)], seed: 1), 0)
    #expect(sleepRemainingMs(run(unknown, .setSleepTimer(.track), 0), now: 0) == nil)
  }

  @Test("counts the end of the queue through what is left of it, unless a length is unknown or repeat one never ends")
  func countsEndOfQueue() {
    let session = run(playing(3), .setSleepTimer(.queue), 0)
    #expect(sleepRemainingMs(session, now: 50_000) == Double(150_000 + 400_000))
    #expect(sleepRemainingMs(run(session, .setRepeat(.one), 0), now: 50_000) == nil)
    let unknown = run(session, .enqueue(tracks: [seed(7, durationMs: 0)], placement: .last), 0)
    #expect(sleepRemainingMs(unknown, now: 0) == nil)
  }

  @Test("a blocked song left as current does not count down or mute playback", arguments: [RepeatMode.off, .one])
  func blockedCurrentSong(_ mode: RepeatMode) {
    var session = run(playing(1), .setAutoplay(false), 0)
    session = run(session, .setRepeat(mode), 0)
    session = run(session, .setSleepTimer(.queue), 0)
    session = run(session, .setBlockedTracks(trackIds: [track(1)], blocked: true), 195_000)
    #expect(!session.playing)
    #expect(session.current?.blocked == true)
    #expect(sleepTimerLabel(session, now: 195_000) == "End of queue")
    let retry = run(session, .play(), 196_000)
    #expect(sleepTimerLabel(retry, now: 196_000) == "End of queue")
    #expect(sleepFade(retry, now: 196_000) == 1)
  }

  @Test("the queue timer fades on the last playable song, including under Repeat One", arguments: [RepeatMode.off, .one])
  func fadesOnLastPlayableSong(mode: RepeatMode) {
    var session = run(playing(2), .enqueue(tracks: [seed(3, durationMs: 0)], placement: .next), 0)
    session = run(session, .setBlockedTracks(trackIds: [track(2), track(3)], blocked: true), 0)
    session = run(session, .setRepeat(mode), 0)
    session = run(session, .setSleepTimer(.queue), 0)
    #expect(sleepRemainingMs(session, now: 195_000) == 5000)
    #expect(sleepFade(session, now: 195_000) == 0.5)
    #expect(!run(session, .trackEnded(entryId: session.current!.id), 200_000).playing)
  }

  @Test("fades over the last seconds only")
  func fades() {
    let session = run(playing(), .setSleepTimer(.time(durationMs: minute)), 0)
    #expect(sleepFade(session, now: 0) == 1)
    #expect(sleepFade(session, now: Double(minute) - sleepFadeMs) == 1)
    #expect(abs(sleepFade(session, now: Double(minute) - sleepFadeMs / 2) - 0.5) < 0.005)
    #expect(sleepFade(session, now: Double(minute)) == 0)
    #expect(sleepFade(playing(), now: 0) == 1)
  }

  @Test("words the timer for the player and for a screen reader")
  func wordsTheTimer() {
    // `sleepTimerAccessibilityLabel` is not ported; these are the player's words only.
    let timed = run(playing(), .setSleepTimer(.time(durationMs: 60 * minute)), 0)
    #expect(sleepTimerLabel(timed, now: 0) == "1:00:00")
    #expect(sleepTimerLabel(timed, now: Double(59 * minute + 500)) == "1:00")
    let song = run(.initial, .playTracks(tracks: [seed(1, durationMs: 0)], seed: 1), 0)
    let atEnd = run(song, .setSleepTimer(.track), 0)
    #expect(sleepTimerLabel(atEnd, now: 0) == "End of song")
    #expect(sleepTimerLabel(playing(), now: 0) == nil)
  }

  @Test("offers the lengths and the ends, named after where playback started, and marks the one set")
  func offersChoices() {
    #expect(sleepTimerChoices(PlaybackContext(type: .album, id: nil, title: "A")).map(\.label) == [
      "5 minutes", "10 minutes", "15 minutes", "30 minutes", "45 minutes", "1 hour", "End of song", "End of album",
    ])
    #expect(sleepTimerChoices(PlaybackContext(type: .playlist, id: nil, title: "P")).last!.label == "End of playlist")
    #expect(sleepTimerChoices(nil).last!.label == "End of queue")
    #expect(sleepTimerChoiceId(.time(endsAt: 0, durationMs: 15 * minute)) == "15")
    #expect(sleepTimerChoiceId(.time(endsAt: 0, durationMs: 7 * minute)) == nil)
    #expect(sleepTimerChoiceId(.queue) == "queue")
    #expect(sleepTimerChoiceId(nil) == nil)
  }

  @Test("guards non-positive or non-finite rate, non-finite timestamps, and huge durations without trapping")
  func guardsInvalidRatesAndTimestamps() {
    for badRate in [0.0, -1.0, .nan, .infinity, -.infinity, Double.leastNonzeroMagnitude] {
      var trackSession = run(playing(), .setSleepTimer(.track), 0)
      trackSession.rate = badRate
      #expect(sleepRemainingMs(trackSession, now: 0) == nil)
      #expect(sleepFade(trackSession, now: 0) == 1)
      #expect(sleepTimerLabel(trackSession, now: 0) == "End of song")

      var queueSession = run(playing(2), .setSleepTimer(.queue), 0)
      queueSession.rate = badRate
      #expect(sleepRemainingMs(queueSession, now: 0) == nil)
      #expect(sleepFade(queueSession, now: 0) == 1)
      #expect(sleepTimerLabel(queueSession, now: 0) == "End of queue")
    }

    // Non-finite positionMs or now does not divide into NaN/Inf or trap.
    let endOfSong = run(playing(), .setSleepTimer(.track), 0)
    #expect(sleepRemainingMs(endOfSong, now: 0, positionMs: .nan) == nil)
    #expect(sleepRemainingMs(endOfSong, now: 0, positionMs: .infinity) == nil)
    #expect(sleepRemainingMs(endOfSong, now: 0, positionMs: -.infinity) == nil)
    #expect(sleepTimerLabel(endOfSong, now: 0, positionMs: .nan) == "End of song")

    // Non-finite time timer timestamps return nil cleanly rather than trapping or saying "End of queue".
    var infTimer = playing()
    infTimer.sleepTimer = .time(endsAt: .infinity, durationMs: minute)
    #expect(sleepRemainingMs(infTimer, now: 0) == nil)
    #expect(sleepFade(infTimer, now: 0) == 1)
    #expect(sleepTimerLabel(infTimer, now: 0) == nil)

    var nanTimer = playing()
    nanTimer.sleepTimer = .time(endsAt: .nan, durationMs: minute)
    #expect(sleepRemainingMs(nanTimer, now: 0) == nil)
    #expect(sleepTimerLabel(nanTimer, now: 0) == nil)

    let normalTimer = run(playing(), .setSleepTimer(.time(durationMs: minute)), 0)
    #expect(sleepRemainingMs(normalTimer, now: .nan) == nil)
    #expect(sleepRemainingMs(normalTimer, now: -.infinity) == nil)
    #expect(sleepTimerLabel(normalTimer, now: .nan) == nil)

    // Huge finite timestamps clamp safely instead of trapping on Int conversion.
    var hugeTimer = playing()
    hugeTimer.sleepTimer = .time(endsAt: Double.greatestFiniteMagnitude, durationMs: minute)
    #expect(sleepRemainingMs(hugeTimer, now: 0) == Double.greatestFiniteMagnitude)
    #expect(sleepFade(hugeTimer, now: 0) == 1)
    #expect(sleepTimerLabel(hugeTimer, now: 0) != nil)

    hugeTimer.sleepTimer = .time(endsAt: Double(Int.max) * 1000, durationMs: minute)
    #expect(sleepTimerLabel(hugeTimer, now: 0) != nil)
  }
}
