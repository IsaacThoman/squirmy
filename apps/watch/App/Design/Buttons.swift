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
    let hitInset: CGFloat = size < 40 ? -6 : 0
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: size * 0.4, weight: .semibold))
        .frame(width: size, height: size)
        .contentShape(Circle().inset(by: hitInset))
    }
    .buttonStyle(GlassCircleStyle(tint: tint, prominent: prominent))
    .contentShape(Circle().inset(by: hitInset))
    .accessibilityLabel(label)
  }
}

/// Liquid Glass in a circle, tinted, that gives under the finger. Solid with Reduce Transparency.
struct GlassCircleStyle: ButtonStyle {
  var tint: Color?
  var prominent = false

  func makeBody(configuration: Configuration) -> some View {
    GlassCircleBody(configuration: configuration, tint: tint, prominent: prominent)
  }

  private struct GlassCircleBody: View {
    let configuration: Configuration
    let tint: Color?
    let prominent: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
      let label = configuration.label
        .foregroundStyle(prominent ? Theme.onAccent : .white)
      Group {
        if reduceTransparency {
          label.background(solidFill, in: Circle())
        } else {
          label.glassEffect(glass, in: Circle())
        }
      }
      .scaleEffect(!reduceMotion && configuration.isPressed ? 0.92 : 1)
      .opacity(reduceMotion && configuration.isPressed ? 0.78 : 1)
      .animation(reduceMotion ? .linear(duration: 0.12) : .snappy(duration: 0.18), value: configuration.isPressed)
    }

    private var solidFill: Color {
      if prominent { return tint ?? Theme.accent }
      return configuration.isPressed ? Color(hex: 0x3A_36_44) : Theme.surface
    }

    private var glass: Glass {
      let base = Glass.regular.interactive()
      if prominent { return base.tint(tint ?? Theme.accent) }
      return tint.map { base.tint($0.opacity(0.35)) } ?? base
    }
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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
      configuration.label
        .scaleEffect(!reduceMotion && pressed ? style.pressedScale : 1)
        .opacity(pressed ? 0.85 : 1)
        .animation(reduceMotion ? .linear(duration: 0.12) : .snappy(duration: 0.18), value: pressed)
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

/**
 * A list row that does something on a tap and nothing on a swipe to the side. A `Button` takes a
 * sideways swipe that lifts inside the row for a tap, and where the list offers nothing on that
 * side (Up next keeps its row actions on a swipe to the left) a swipe to the right would play the
 * song. A tap gesture fails once the finger travels. VoiceOver activates it as a button.
 */
struct TapRow<Label: View>: View {
  let action: () -> Void
  @ViewBuilder var label: () -> Label

  var body: some View {
    label()
      .contentShape(Rectangle())
      .onTapGesture(perform: action)
      .accessibilityAddTraits(.isButton)
      .accessibilityAction(.default, action)
  }
}

/**
 * The body of the button styles below: it fires on a tap and on nothing else. A `Button` takes a
 * sideways swipe that lifts inside it for a tap, so a swipe to the right across a pill in the "…"
 * menu or a device on the output page chose it. A tap gesture fails once the finger travels, and
 * the pressed look comes from a press that ends when it does. VoiceOver activates the button as
 * before, and `.disabled` still holds.
 */
private struct TapOnlyBody<Content: View>: View {
  let configuration: PrimitiveButtonStyleConfiguration
  @ViewBuilder let content: (_ pressed: Bool, _ reduceMotion: Bool) -> Content
  @State private var pressed = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    content(pressed, reduceMotion)
      .contentShape(Rectangle())
      .onTapGesture { configuration.trigger() }
      .onLongPressGesture(minimumDuration: .infinity, maximumDistance: 10, perform: {}) { pressed = $0 }
  }
}

/// A list row's look for content that is a `Button`: the row highlights itself. Taps only.
struct PlainRowStyle: PrimitiveButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    TapOnlyBody(configuration: configuration) { pressed, reduceMotion in
      configuration.label
        .opacity(pressed ? 0.7 : 1)
        .scaleEffect(!reduceMotion && pressed ? 0.98 : 1)
        .animation(reduceMotion ? .linear(duration: 0.12) : .snappy(duration: 0.15), value: pressed)
    }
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

/// A row over a cover's colours that is a button: the platter, brighter and a little smaller under the finger. Taps only.
struct CoverPlatterStyle: PrimitiveButtonStyle {
  var cornerRadius: CGFloat = Theme.rowRadius

  func makeBody(configuration: Configuration) -> some View {
    TapOnlyBody(configuration: configuration) { pressed, reduceMotion in
      configuration.label
        .background(CoverPlatter(raised: pressed), in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .scaleEffect(!reduceMotion && pressed ? 0.97 : 1)
        .animation(reduceMotion ? .linear(duration: 0.12) : .snappy(duration: 0.15), value: pressed)
    }
  }
}
