import SwiftUI

/// A resting title never runs an animation. When it overflows, the second
/// copy follows after 32 points and lands on the same pixel as the first.
struct JamMarquee: View {
  let text: String
  let font: Font
  var mini = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scene
  @State private var length: CGFloat = 0
  @State private var offset: CGFloat = 0

  private struct Run: Hashable {
    let text: String
    let length: CGFloat
    let width: CGFloat
    let active: Bool
  }

  var body: some View {
    let line = Text(text).font(font).lineLimit(1)
    line.hidden()
      .frame(maxWidth: .infinity, alignment: .leading)
      .overlay {
        GeometryReader { geometry in
          let width = geometry.size.width
          let scrolls = length > width && !reduceMotion && scene == .active
          let fade = min(width * 0.4, mini ? 9 : 16)
          HStack(spacing: 32) {
            line.fixedSize()
              .background {
                GeometryReader { measure in
                  Color.clear
                    .onAppear { length = measure.size.width }
                    .onChange(of: measure.size.width) { length = $0 }
                }
              }
            if scrolls { line.fixedSize() }
          }
          .offset(x: offset)
          .frame(width: width, alignment: .leading)
          .mask {
            if scrolls {
              LinearGradient(stops: [
                .init(color: .clear, location: 0), .init(color: .white, location: fade / (width + fade)),
                .init(color: .white, location: width / (width + fade)), .init(color: .clear, location: 1),
              ], startPoint: .leading, endPoint: .trailing)
              .padding(.leading, -fade)
            } else { Rectangle() }
          }
          .task(id: Run(text: text, length: length, width: width, active: scrolls)) {
            offset = 0
            guard scrolls, width > 0 else { return }
            let distance = length + 32
            while !Task.isCancelled {
              do {
                try await Task.sleep(for: .milliseconds(2_200))
                withAnimation(.easeInOut(duration: distance / 34)) { offset = -distance }
                try await Task.sleep(for: .seconds(distance / 34))
                offset = 0
              } catch { return }
            }
          }
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(text)
  }
}

/// Skip from the cover or the mini-player. A vertical pull remains a dismissal.
struct JamSkipGesture: ViewModifier {
  @EnvironmentObject private var client: JamClient
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @GestureState private var drag: CGFloat = 0

  func body(content: Content) -> some View {
    content
      .offset(x: reduceMotion ? 0 : drag)
      .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.85), value: drag == 0)
      .simultaneousGesture(DragGesture(minimumDistance: 10, coordinateSpace: .global)
        .updating($drag) { move, delta, _ in
          if abs(move.translation.width) > abs(move.translation.height) { delta = move.translation.width }
        }
        .onEnded { move in
          let x = move.translation.width
          guard abs(x) > abs(move.translation.height), client.connected else { return }
          let velocity: CGFloat
          if #available(iOS 17.0, *) { velocity = move.velocity.width }
          else { velocity = (move.predictedEndTranslation.width - x) * 2 }
          guard JamPlayerLayout.skips(distance: x, velocity: velocity) else { return }
          UISelectionFeedbackGenerator().selectionChanged()
          client.send(x < 0 ? .next : .previous())
        })
  }
}

/// The phone uses its synthetic levels for a remote output. Draw that same
/// six-bar indicator without loading a player, meter or audio session.
struct JamPlayingBars: View {
  let playing: Bool
  @Environment(\.jamPlayerCovering) private var covered
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scene

  var body: some View {
    let active = playing && !covered && !reduceMotion && scene == .active
    TimelineView(.animation(minimumInterval: 1 / 30, paused: !active)) { _ in
      let levels = active ? PlayingBarsMotion.synthetic(ProcessInfo.processInfo.systemUptime) : PlayingBarsMotion.resting
      Path { path in
        for (index, level) in levels.enumerated() {
          let height = 2.5 + 11.5 * CGFloat(level)
          let rect = CGRect(x: 4.5 * CGFloat(index), y: (14 - height) / 2, width: 2.5, height: height)
          path.addRoundedRect(in: rect, cornerSize: CGSize(width: 1.25, height: 1.25))
        }
      }
      .fill()
    }
    .frame(width: 25, height: 14)
    .accessibilityHidden(true)
  }
}
