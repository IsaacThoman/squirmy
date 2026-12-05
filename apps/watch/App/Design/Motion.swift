import SwiftUI

/**
 * The app's animations, by purpose, each one off (or a plain fade) with Reduce Motion:
 *
 * ```swift
 * @Environment(\.accessibilityReduceMotion) private var reduceMotion
 * withAnimation(Motion.snappy(reduceMotion)) { expanded.toggle() }
 * view.animation(Motion.spring(reduceMotion), value: state)
 * ```
 */
enum Motion {
  /// Controls answering a tap (play/pause, a toggle).
  static func snappy(_ reduceMotion: Bool) -> Animation { reduceMotion ? .easeInOut(duration: 0.15) : .snappy(duration: 0.28) }
  /// Layout changes (Now Playing's idle layout, a card growing).
  static func spring(_ reduceMotion: Bool) -> Animation { reduceMotion ? .easeInOut(duration: 0.2) : .spring(response: 0.5, dampingFraction: 0.86) }
  /// Something arriving (a toast, a loaded image).
  static func arrive(_ reduceMotion: Bool) -> Animation { reduceMotion ? .easeOut(duration: 0.18) : .spring(response: 0.38, dampingFraction: 0.78) }
  /// Fading between states that do not move.
  static let fade = Animation.easeInOut(duration: 0.25)
}

extension View {
  /// Cards and tiles: shrink and fade as they leave the top or bottom of a scroll view, as the
  /// watch's own lists do. Still with Reduce Motion.
  func edgeScaling() -> some View {
    modifier(EdgeScaling())
  }
}

private struct EdgeScaling: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    let still = reduceMotion
    return content.scrollTransition(.interactive, axis: .vertical) { view, phase in
      view
        .scaleEffect(still || phase.isIdentity ? 1 : 0.86, anchor: phase.value < 0 ? .bottom : .top)
        .opacity(phase.isIdentity ? 1 : 0.45)
        .blur(radius: still || phase.isIdentity ? 0 : 1.5)
    }
  }
}
