import SwiftUI

/**
 * One line of text that scrolls sideways when it does not fit, pausing at the start of each
 * pass, as the titles on Apple's players do. A title only a little too long shrinks slightly
 * instead (to `minimumScale`), so a short one never scrolls. While it scrolls, both ends fade:
 * the far one always, the near one only while the text is moving, so the first letters are
 * crisp while it waits. With `passes` it stops at its start after that many (Now Playing at rest,
 * as Apple's resting player keeps its text still), its far end faded. It stays still with Reduce
 * Motion and in Always On. Give it a font and colour with the usual modifiers.
 */
struct MarqueeText: View {
  let text: String
  /// Ends with the explicit badge, which scrolls with the title.
  var explicit = false
  var alignment: HorizontalAlignment = .center
  /// Points a second.
  var speed: Double = 28
  var pause: Double = 2.2
  var gap: CGFloat = 32
  /// How far a line that nearly fits may shrink rather than scroll.
  var minimumScale: CGFloat = 0.9
  /// Stops after this many passes (nil: keeps going).
  var passes: Int?
  /// Keeps it still, as in Always On, where the screen that owns it knows best (a page's
  /// container may not pass the luminance down).
  var still = false

  @State private var available: CGFloat = 0
  @State private var natural: CGFloat = 0
  @State private var phase: Phase = .paused
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  /// The width of each faded end.
  private let fade: CGFloat = 12

  private enum Phase: Equatable {
    case paused
    case scrolling(Date)
    case finished
  }

  private struct CycleKey: Equatable {
    var text: String
    var explicit: Bool
    var passes: Int?
    var canScroll: Bool
    var natural: CGFloat
  }

  private var label: Text {
    let badge = explicit ? Text(" \(Text(Image(systemName: "e.square.fill")).foregroundStyle(.white.opacity(0.55)))") : Text("")
    return Text("\(text)\(badge)")
  }

  /// Too long even at the smallest size it may take.
  private var overflows: Bool { natural * minimumScale > available + 1 && available > 0 }
  private var canScroll: Bool { overflows && !reduceMotion && !dimmed && !still }

  var body: some View {
    // The hidden copy sets the line's height and measures the room; the shown one is drawn over it.
    label
      .lineLimit(1)
      .hidden()
      .frame(maxWidth: .infinity, alignment: Alignment(horizontal: alignment, vertical: .center))
      .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { available = $0 }
      .background(alignment: .leading) {
        label.lineLimit(1).fixedSize().hidden()
          .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { natural = $0 }
      }
      .overlay(alignment: Alignment(horizontal: alignment, vertical: .center)) {
        // Whichever form it takes, one line is drawn: a change (scrolling starting or stopping as
        // the player wakes or rests) swaps it at once rather than cross-fading two copies while
        // the layout around them moves.
        shown.contentTransition(.identity)
      }
      .task(id: CycleKey(text: text, explicit: explicit, passes: passes, canScroll: canScroll, natural: natural)) {
        await runCycle()
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(explicit ? "\(text), Explicit" : text)
      .accessibilityAddTraits(.isStaticText)
  }

  @ViewBuilder private var shown: some View {
    if case .scrolling(let started) = phase, canScroll {
      TimelineView(.animation(minimumInterval: 1 / 30)) { context in
        let distance = natural + gap
        let offset = min(distance, max(0, CGFloat(context.date.timeIntervalSince(started) * speed)))
        HStack(spacing: gap) {
          label.lineLimit(1).fixedSize()
          label.lineLimit(1).fixedSize()
        }
        .offset(x: -offset)
        .frame(width: available, alignment: .leading)
        .clipped()
        .mask(edgeFade(leading: leadingFade(offset)))
      }
      .transition(.identity)
    } else if canScroll {
      // Stationary pause or finished passes: one full-width label at zero offset with the same
      // trailing edge fade as the start/end of a scroll pass, keeping the timeline stopped.
      label
        .lineLimit(1)
        .fixedSize()
        .frame(width: available, alignment: .leading)
        .clipped()
        .mask(edgeFade(leading: 0))
        .transition(.identity)
    } else {
      // Fits (with gentle shrink if needed), or still due to Reduce Motion / Always On.
      label.lineLimit(1).minimumScaleFactor(minimumScale).truncationMode(.tail)
        .transition(.identity)
    }
  }

  /// Alternates between a zero-tick stationary pause and a bounded active scroll pass.
  private func runCycle() async {
    phase = .paused
    guard canScroll, natural > 0, speed > 0 else { return }
    var completed = 0
    while !Task.isCancelled {
      if let passes, completed >= passes {
        phase = .finished
        return
      }
      phase = .paused
      if pause > 0 {
        try? await Task.sleep(for: .seconds(pause))
        guard !Task.isCancelled else { return }
      }
      let travel = Double(natural + gap) / speed
      guard travel > 0 else { return }
      phase = .scrolling(Date())
      try? await Task.sleep(for: .seconds(travel))
      guard !Task.isCancelled else { return }
      completed += 1
    }
  }

  /// The near end's fade, 0–1: none while the line waits at its start, eased in as it sets off
  /// and out as the next pass arrives, so it never snaps.
  private func leadingFade(_ offset: CGFloat) -> CGFloat {
    let distance = natural + gap
    return max(0, min(1, offset / fade, (distance - offset) / fade))
  }

  private func edgeFade(leading: CGFloat) -> some View {
    let edge = available > 0 ? min(0.3, fade / available) : 0.1
    return LinearGradient(stops: [
      .init(color: .black.opacity(1 - leading), location: 0),
      .init(color: .black, location: edge),
      .init(color: .black, location: 1 - edge),
      .init(color: .clear, location: 1),
    ], startPoint: .leading, endPoint: .trailing)
  }
}
