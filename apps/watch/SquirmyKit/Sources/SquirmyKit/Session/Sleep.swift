import Foundation

/// The sleep timer as apps show it, ported from client-core's `session/sleep.ts`.

public struct SleepTimerChoice: Sendable, Hashable, Identifiable {
  public var id: String
  public var label: String
  public var request: SleepTimerRequest
}

/// The lengths offered, shortest first.
public let sleepTimerLengths: [SleepTimerChoice] = [5, 10, 15, 30, 45, 60].map { minutes in
  SleepTimerChoice(id: String(minutes), label: minutes == 60 ? "1 hour" : "\(minutes) minutes", request: .time(durationMs: minutes * 60_000))
}

/// Every choice a sleep timer menu offers, in order.
public func sleepTimerChoices(_ context: PlaybackContext?) -> [SleepTimerChoice] {
  sleepTimerLengths + [
    SleepTimerChoice(id: "track", label: "End of song", request: .track),
    SleepTimerChoice(id: "queue", label: endOfQueueLabel(context), request: .queue),
  ]
}

private func endOfQueueLabel(_ context: PlaybackContext?) -> String {
  switch context?.type {
  case .album: "End of album"
  case .playlist: "End of playlist"
  default: "End of queue"
  }
}

/// The id of the choice the timer was set with, for a check mark.
public func sleepTimerChoiceId(_ timer: SleepTimer?) -> String? {
  switch timer {
  case nil: nil
  case .track: "track"
  case .queue: "queue"
  case .time(_, let durationMs): sleepTimerLengths.first { $0.request == .time(durationMs: durationMs) }?.id
  }
}

/// Milliseconds until the sleep timer stops playback; nil when not known or none is set.
public func sleepRemainingMs(_ session: Session, now: Double, positionMs: Double? = nil) -> Double? {
  remainingSleepTime(session, now: now, positionMs: positionMs, queuedDuration: sleepQueueDuration(session.queue))
}

/// Duration after the current song, reused until the queue changes.
func sleepQueueDuration(_ queue: SessionQueue) -> Double? {
  var total = 0.0
  for list in [queue.manual, queue.queue] {
    for entry in list where entry.isPlayable {
      guard entry.durationMs > 0 else { return nil }
      total += Double(entry.durationMs)
    }
  }
  return total
}

func remainingSleepTime(_ session: Session, now: Double, positionMs: Double?, queuedDuration: @autoclosure () -> Double?) -> Double? {
  guard let timer = session.sleepTimer else { return nil }
  if case .time(let endsAt, _) = timer {
    let remaining = endsAt - now
    guard remaining.isFinite else { return nil }
    return max(0, remaining)
  }
  guard let current = session.current, current.durationMs > 0, current.state != .failed else { return nil }
  guard session.rate.isFinite, session.rate > 0 else { return nil }
  let position = positionMs ?? positionAt(session, now)
  guard position.isFinite else { return nil }
  let left = max(0, Double(current.durationMs) - position)
  if timer == .track {
    let remaining = left / session.rate
    return remaining.isFinite ? remaining : nil
  }
  // Repeat One waits indefinitely only while another playable entry is still queued.
  // On the last song, trackEnded pauses before the repeat starts.
  guard let queued = queuedDuration(), session.repeat != .one || queued == 0 else { return nil }
  let remaining = (left + queued) / session.rate
  return remaining.isFinite ? remaining : nil
}

/// How loud the playing device should be because of the sleep timer: 1 until the last `sleepFadeMs`, then down to 0.
public func sleepFade(_ session: Session, now: Double, positionMs: Double? = nil) -> Double {
  guard let remaining = sleepRemainingMs(session, now: now, positionMs: positionMs), remaining.isFinite else { return 1 }
  return min(1, max(0, remaining / sleepFadeMs))
}

/// The short line a player shows beside a moon: the time left, or what it waits for.
public func sleepTimerLabel(_ session: Session, now: Double, positionMs: Double? = nil) -> String? {
  guard let timer = session.sleepTimer else { return nil }
  guard let remaining = sleepRemainingMs(session, now: now, positionMs: positionMs), remaining.isFinite else {
    switch timer {
    case .time: return nil
    case .track: return "End of song"
    case .queue: return endOfQueueLabel(session.context)
    }
  }
  let rawSeconds = (max(0, remaining) / 1000).rounded(.up)
  guard rawSeconds.isFinite else { return nil }
  let seconds = rawSeconds >= Double(Int.max) ? Int.max : Int(rawSeconds)
  if seconds < 3600 { return formatDuration(Double(seconds) * 1000) }
  let rest = formatDuration(Double(seconds % 3600) * 1000)
  return "\(seconds / 3600):\(String(repeating: "0", count: max(0, 5 - rest.count)))\(rest)"
}
