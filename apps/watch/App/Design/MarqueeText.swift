import SwiftUI

/**
 * One line of text that scrolls sideways when it does not fit, pausing at the start of each
 * pass, as the titles on Apple's players do. It stays still (truncated) with Reduce Motion and
 * in Always On. Give it a font and colour with the usual modifiers.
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

  @State private var available: CGFloat = 0
  @State private var natural: CGFloat = 0
  @State private var start = Date()
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  private var label: Text {
    guard explicit else { return Text(text) }
    return Text("\(text) \(Text(Image(systemName: "e.square.fill")).foregroundStyle(.white.opacity(0.55)))")
  }

  private var scrolls: Bool { natural > available + 1 && available > 0 && !reduceMotion && !dimmed }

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
        if scrolls {
          TimelineView(.animation) { context in
            HStack(spacing: gap) {
              label.lineLimit(1).fixedSize()
              label.lineLimit(1).fixedSize()
            }
            .offset(x: -offset(at: context.date))
            .frame(width: available, alignment: .leading)
          }
          .clipped()
          .mask(edgeFade)
        } else {
          label.lineLimit(1).truncationMode(.tail)
        }
      }
      .onChange(of: text) { start = Date() }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(explicit ? "\(text), Explicit" : text)
      .accessibilityAddTraits(.isStaticText)
  }

  private func offset(at date: Date) -> CGFloat {
    let distance = natural + gap
    let travel = distance / speed
    let cycle = pause + travel
    let elapsed = date.timeIntervalSince(start).truncatingRemainder(dividingBy: cycle)
    return elapsed < pause ? 0 : CGFloat((elapsed - pause) * speed)
  }

  private var edgeFade: some View {
    LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.06), .init(color: .black, location: 0.94), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing)
  }
}
