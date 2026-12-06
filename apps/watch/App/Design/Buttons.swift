import SwiftUI

/**
 * A round Liquid Glass button with a glyph: Now Playing's transport, the "…" on cards and
 * pages, the play button on an album's first page. `tint` colours the glass (a cover's
 * colour); `prominent` fills it, for the one main action on a page.
 */
struct GlassCircleButton: View {
  let symbol: String
  let label: String
  var size: CGFloat = 36
  var tint: Color?
  var prominent = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: size * 0.4, weight: .semibold))
        .frame(width: size, height: size)
        .contentShape(Circle())
    }
    .buttonStyle(GlassCircleStyle(tint: tint, prominent: prominent))
    .accessibilityLabel(label)
  }
}

/// Liquid Glass in a circle, tinted, that gives under the finger.
struct GlassCircleStyle: ButtonStyle {
  var tint: Color?
  var prominent = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(prominent ? Theme.onAccent : .white)
      .glassEffect(glass, in: Circle())
      .scaleEffect(configuration.isPressed ? 0.92 : 1)
      .animation(.snappy(duration: 0.18), value: configuration.isPressed)
  }

  private var glass: Glass {
    let base = Glass.regular.interactive()
    if prominent { return base.tint(tint ?? Theme.accent) }
    return tint.map { base.tint($0.opacity(0.35)) } ?? base
  }
}

/**
 * A button that also does something while held: `onHold` fires once it has been held for
 * `minimumDuration`, `onRelease` when the finger lifts after that. A hold never also taps.
 * Rows use it for their menu (`.menuOnHold`), Now Playing's skip buttons for scrubbing.
 */
struct HoldableButtonStyle: PrimitiveButtonStyle {
  var minimumDuration = 0.45
  var pressedScale: CGFloat = 0.96
  let onHold: () -> Void
  var onRelease: () -> Void = {}

  func makeBody(configuration: Configuration) -> some View {
    HoldableBody(configuration: configuration, style: self)
  }

  private struct HoldableBody: View {
    let configuration: Configuration
    let style: HoldableButtonStyle
    @State private var pressed = false
    @State private var held = false

    var body: some View {
      configuration.label
        .scaleEffect(pressed ? style.pressedScale : 1)
        .opacity(pressed ? 0.85 : 1)
        .animation(.snappy(duration: 0.18), value: pressed)
        .contentShape(Rectangle())
        .onTapGesture { configuration.trigger() }
        .onLongPressGesture(minimumDuration: style.minimumDuration, maximumDistance: 18) {
          held = true
          style.onHold()
        } onPressingChanged: { pressing in
          pressed = pressing
          if !pressing && held {
            held = false
            style.onRelease()
          }
        }
    }
  }
}

/// A list row's look for content that is a `Button`: the row highlights itself.
struct PlainRowStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.7 : 1)
      .scaleEffect(configuration.isPressed ? 0.98 : 1)
      .animation(.snappy(duration: 0.15), value: configuration.isPressed)
  }
}

/**
 * The fill of rows drawn over a cover's colours (the "…" menu, Up next): a translucent light
 * platter, as Apple's are, with no glass rim to compete with the cover. Solid with Reduce
 * Transparency.
 */
struct CoverPlatter: ShapeStyle {
  /// The song playing, or a row under the finger.
  var raised = false

  func resolve(in environment: EnvironmentValues) -> Color {
    if environment.accessibilityReduceTransparency { return raised ? Color(hex: 0x3A_36_44) : Theme.surface }
    return .white.opacity(raised ? 0.2 : 0.12)
  }
}

/// A row over a cover's colours that is a button: the platter, brighter and a little smaller under the finger.
struct CoverPlatterStyle: ButtonStyle {
  var cornerRadius: CGFloat = Theme.rowRadius

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(CoverPlatter(raised: configuration.isPressed), in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
      .animation(.snappy(duration: 0.15), value: configuration.isPressed)
  }
}
