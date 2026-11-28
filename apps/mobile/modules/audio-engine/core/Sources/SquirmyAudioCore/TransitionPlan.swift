import Foundation

/// The playback descriptor's `timing`: where an item's music starts and ends, in
/// milliseconds of the file, from the server's sonic analysis. Each is nil when unknown.
struct ItemTiming: Equatable {
  var audibleStartMs: Double?
  var audibleEndMs: Double?
  var introEndMs: Double?
  var outroStartMs: Double?
  var bpm: Double?
  var beatOffsetMs: Double?
}

/**
 * Where a crossfade between two items starts and ends: client-core's `crossfadePlan`
 * (`packages/client-core/src/transition.ts`), rule for rule, so the phone and the web place a
 * fade the same way; `TransitionPlanTests` has the same cases as its tests.
 *
 * - The fade is the length set, but no more than half of either item.
 * - Silence is skipped: the fade ends where the outgoing item falls silent (`audibleEndMs`),
 *   and the incoming one starts where its sound does (`audibleStartMs`).
 * - With Smart transitions, the fade lasts as long as the longer of the outgoing item's outro
 *   and the incoming one's intro, at least `smartShortestMs` and at most the length set.
 *
 * Timing that does not fit the item (an end before its middle, a start after it) is ignored.
 */
struct TransitionPlan: Equatable {
  /// How long both items play together.
  var fadeMs: Double
  /// Where the outgoing item falls silent: the fade ends here, and the item with it.
  var outgoingEndMs: Double
  /// Where the incoming item starts when the fade does.
  var incomingStartMs: Double

  static let smartShortestMs = 1000.0

  static func make(outgoingMs: Double, outgoing: ItemTiming?, incomingMs: Double?, incoming: ItemTiming?, seconds: Double, smart: Bool) -> TransitionPlan {
    let inLength = incomingMs ?? .infinity
    let fade = max(0, min(seconds * 1000, outgoingMs / 2, inLength / 2))
    let end = within(outgoing?.audibleEndMs, outgoingMs / 2, outgoingMs) ?? outgoingMs
    let start = incomingStart(incomingMs: incomingMs, incoming: incoming)
    let plain = TransitionPlan(fadeMs: fade, outgoingEndMs: end, incomingStartMs: start)
    guard smart else { return plain }
    let outroStart = within(outgoing?.outroStartMs, outgoingMs / 2, end)
    let introEnd = within(incoming?.introEndMs, start, inLength / 2)
    let span = max(outroStart.map { end - $0 } ?? 0, introEnd.map { $0 - start } ?? 0)
    let duration = outroStart == nil && introEnd == nil ? fade : min(fade, max(smartShortestMs, span))
    let matched = beatMatchedFade(outgoing, incoming, outgoingMs, inLength, end, start, duration)
    return TransitionPlan(fadeMs: matched, outgoingEndMs: end, incomingStartMs: start)
  }

  /// Place the first incoming beat in the fade on the nearest outgoing beat.
  private static func beatMatchedFade(
    _ out: ItemTiming?, _ into: ItemTiming?, _ outLength: Double, _ inLength: Double,
    _ end: Double, _ start: Double, _ fade: Double
  ) -> Double {
    let inEnd = within(into?.audibleEndMs, inLength / 2, inLength) ?? inLength
    guard fade > 0, let outBpm = out?.bpm, outBpm.isFinite, outBpm > 0,
          let inBpm = into?.bpm, inBpm.isFinite, inBpm > 0,
          let outBeat = within(out?.beatOffsetMs, 0, end),
          let inBeat = within(into?.beatOffsetMs, 0, inEnd) else { return fade }
    let ratio = inBpm / outBpm
    let normalized = ratio / pow(2, floor(log2(ratio) + 0.5))
    guard abs(normalized - 1) <= 0.06 + Double.ulpOfOne else { return fade }
    let outPeriod = 60_000 / outBpm
    let inPeriod = 60_000 / inBpm
    let outStart = within(out?.audibleStartMs, 0, outLength / 2) ?? 0
    let maxFade = min(outLength / 2, inLength / 2, end - outStart, inEnd - start)
    let boundedFade = min(fade, maxFade)
    let incomingBeat = inBeat + max(0, ceil((start - inBeat) / inPeriod)) * inPeriod
    let delay = incomingBeat - start
    let nearest = outBeat + floor((end - boundedFade + delay - outBeat) / outPeriod + 0.5) * outPeriod
    let matchedStart = nearest - delay
    let matchedFade = end - matchedStart
    guard nearest >= outBeat, matchedFade > delay, matchedFade <= maxFade else { return boundedFade }
    return matchedFade
  }

  /// Where the incoming item starts: it depends on its own timing alone.
  static func incomingStart(incomingMs: Double?, incoming: ItemTiming?) -> Double {
    within(incoming?.audibleStartMs, 0, (incomingMs ?? .infinity) / 2) ?? 0
  }

  private static func within(_ value: Double?, _ low: Double, _ high: Double) -> Double? {
    guard let value, value.isFinite, value >= low, value <= high else { return nil }
    return value
  }
}
