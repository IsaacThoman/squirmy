import SwiftUI

/**
 * One line of text that scrolls sideways when it does not fit, pausing at the start of each
 * pass, as the titles on Apple's players do. A title only a little too long shrinks slightly
 * instead (to `minimumScale`), so a short one never scrolls. While it scrolls, both ends fade:
 * the far one always, the near one only while the text is moving, so the first letters are
 * crisp while it waits. It stays still with Reduce Motion and in Always On, dropping a joined
 * artist before it cuts the title short. Give it a font and colour with the usual modifiers.
 */
struct MarqueeText: View {
  let text: String
  /// Ends with the explicit badge, which scrolls with the title.
  var explicit = false
  /// Follows the title on the same line, in `trailingColor`: Now Playing's artist where there is
  /// no room for its own line.
  var trailing: String?
  var trailingColor: Color = .secondary
  var alignment: HorizontalAlignment = .center
  /// Points a second.
  var speed: Double = 28
  var pause: Double = 2.2
  var gap: CGFloat = 32
  /// How far a line that nearly fits may shrink rather than scroll.
  var minimumScale: CGFloat = 0.9
  /// Keeps it still, as in Always On, where the screen that owns it knows best (a page's
  /// container may not pass the luminance down).
  var still = false

  @State private var available: CGFloat = 0
  @State private var natural: CGFloat = 0
  @State private var start = Date()
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  /// The width of each faded end.
  private let fade: CGFloat = 12

  private var label: Text {
    guard let trailing, !trailing.isEmpty else { return title }
    return Text("\(title)\(Text("  ·  \(trailing)").foregroundStyle(trailingColor))")
  }

  private var title: Text {
    let badge = explicit ? Text(" \(Text(Image(systemName: "e.square.fill")).foregroundStyle(.white.opacity(0.55)))") : Text("")
    return Text("\(text)\(badge)")
  }

  /// Too long even at the smallest size it may take.
  private var overflows: Bool { natural * minimumScale > available + 1 && available > 0 }
  private var scrolls: Bool { overflows && !reduceMotion && !dimmed && !still }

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
        // Whichever form it takes, one line is drawn: a change (the artist joined to the title as
        // the player rests, scrolling starting) swaps it at once rather than cross-fading two
        // copies while the layout around them moves.
        shown.contentTransition(.identity)
      }
      .onChange(of: text) { start = Date() }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(explicit ? "\(text), Explicit" : text)
      .accessibilityValue(trailing ?? "")
      .accessibilityAddTraits(.isStaticText)
  }

  @ViewBuilder private var shown: some View {
    if scrolls {
      TimelineView(.animation) { context in
        let offset = offset(at: context.date)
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
    } else if overflows {
      // Still and too long: the title alone where the artist was joined to it, else cut short.
      ViewThatFits(in: .horizontal) {
        title.lineLimit(1)
        title.lineLimit(1).minimumScaleFactor(minimumScale).truncationMode(.tail)
      }
      .transition(.identity)
    } else {
      label.lineLimit(1).minimumScaleFactor(minimumScale).truncationMode(.tail)
        .transition(.identity)
    }
  }

  private func offset(at date: Date) -> CGFloat {
    let distance = natural + gap
    let travel = distance / speed
    let cycle = pause + travel
    let elapsed = date.timeIntervalSince(start).truncatingRemainder(dividingBy: cycle)
    return elapsed < pause ? 0 : CGFloat((elapsed - pause) * speed)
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
