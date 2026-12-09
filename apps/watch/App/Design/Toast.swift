import SwiftUI

/**
 * The pill that confirms an action ("♥ Saved to library", "Playing next"), like Apple's
 * "★ Favorited". It shows `app.notice` for two seconds (four and a half with a button such as
 * "Undo"), then clears it; VoiceOver reads it. Screens only set `app.notice`. Each layer shows it
 * in one place kept for it, where it never lies over text or a cover:
 *
 * - Now Playing: in the transport's place, which steps aside while it shows (Apple's sits there too);
 * - Up next: at its foot, the list ending above it;
 * - a detail page's first screen: in the place of its bottom row (Play, the title and the "…"),
 *   the cover moving up for a taller one;
 * - anywhere else: at the foot of the screen, over a soft scrim (`ToastScrim`).
 *
 * It keeps to one line (two for an error or a note), taking the message's short form where one
 * line has no room, and where two lines are not enough for the whole message either (VoiceOver
 * still hears all of it, `spoken`); a message with a button that fits beside it in neither form goes above the
 * button instead, never cut off. It stops growing at the first accessibility text size.
 */
struct ToastOverlay: View {
  /// Its height while it shows, 0 once it has gone: the screen makes room for it.
  var onHeight: (CGFloat) -> Void = { _ in }
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var shown: Notice?
  @State private var hide: Task<Void, Never>?
  @State private var pillHeight: CGFloat = 0

  var body: some View {
    ZStack {
      if let shown {
        ToastPill(notice: shown) { dismiss() }
          .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { pillHeight = $0 }
          .transition(transition)
          .id(shown.id)
          .onTapGesture { dismiss() }
      }
    }
    .padding(.horizontal, ScreenSize.isCompact ? 2 : 4)
    .onChange(of: app.notice, initial: true) { _, notice in
      guard let notice else { return }
      app.notice = nil
      show(notice)
    }
    .onChange(of: shown == nil ? 0 : pillHeight, initial: true) { _, height in onHeight(height) }
    .onDisappear { onHeight(0) }
  }

  private var transition: AnyTransition {
    if reduceMotion { return .opacity }
    return .move(edge: .bottom).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .bottom))
  }

  private func show(_ notice: Notice) {
    // In one transaction with whatever makes room for it (Up next's list ending above it).
    withAnimation(Motion.arrive(reduceMotion)) { shown = notice }
    let said = notice.spoken ?? notice.message
    let spoken = notice.action.map { "\(said). \($0.title) available." } ?? said
    AccessibilityNotification.Announcement(spoken).post()
    hide?.cancel()
    hide = Task {
      try? await Task.sleep(for: .seconds(Self.seconds(notice)))
      guard !Task.isCancelled else { return }
      dismiss()
    }
  }

  /// Two seconds, three for an error, four and a half with a button. DEBUG
  /// `SQUIRMY_SLOW_TOASTS=1` keeps each four times as long, for UI tests that measure one.
  private static func seconds(_ notice: Notice) -> Double {
    let seconds = notice.action != nil ? 4.5 : notice.kind == .error ? 3.2 : 2.2
    #if DEBUG
      if ProcessInfo.processInfo.environment["SQUIRMY_SLOW_TOASTS"] == "1" { return seconds * 4 }
    #endif
    return seconds
  }

  private func dismiss() {
    hide?.cancel()
    withAnimation(Motion.arrive(reduceMotion)) { shown = nil }
  }
}

/**
 * Where a screen that places its own toast shows it (`ToastSlot()`): Now Playing in its
 * transport's place, Up next at its foot. Only the top layer's slot shows one, and only while
 * `active` (the page on screen).
 */
struct ToastSlot: View {
  var active = true
  var onHeight: (CGFloat) -> Void = { _ in }
  @Environment(\.toastLayerOnTop) private var onTop

  var body: some View {
    if onTop && active {
      ToastOverlay(onHeight: onHeight)
    }
  }
}

extension EnvironmentValues {
  /// The layer around this view is the top one, whose toasts show (see `PresentationLayer`).
  @Entry var toastLayerOnTop = false
  /// The height of the toast at the foot of this layer while one shows, 0 otherwise: a screen
  /// with something there (a detail page's bottom row) steps it aside.
  @Entry var toastInset: CGFloat = 0
}

struct ToastPill: View {
  let notice: Notice
  var dismiss: () -> Void = {}
  @Environment(\.dynamicTypeSize) private var typeSize

  private var symbol: String {
    if let symbol = notice.symbol { return symbol }
    return switch notice.kind {
    case .success: "checkmark"
    case .error: "exclamationmark.triangle.fill"
    case .info: "info.circle"
    }
  }

  var body: some View {
    Group {
      if let action = notice.action {
        // Beside its button the whole message, else its short form; where neither fits (a long
        // message, a small watch, a large text size), the message on its own lines above the button.
        ViewThatFits(in: .horizontal) {
          besideButton(notice.message, action)
          if let short = notice.short { besideButton(short, action) }
          aboveButton(action)
        }
      } else {
        HStack(spacing: 6) {
          icon
          VStack(alignment: .leading, spacing: 0) {
            // The whole message on one line, else its short form, else either whole on two lines
            // rather than a cut-off word; only past all of those a little smaller.
            ViewThatFits(in: .horizontal) {
              Text(notice.message).lineLimit(1)
              if let short = notice.short { Text(short).lineLimit(1) }
              WithinTwoLines {
                ViewThatFits(in: .vertical) {
                  Text(notice.message).fixedSize(horizontal: false, vertical: true)
                  if let short = notice.short { Text(short).fixedSize(horizontal: false, vertical: true) }
                  Text(notice.short ?? notice.message).lineLimit(2).minimumScaleFactor(0.7).fixedSize(horizontal: false, vertical: true)
                }
              }
            }
            detail
          }
        }
        .padding(.trailing, ScreenSize.isCompact ? 10 : 12)
        .padding(.vertical, 8)
      }
    }
    .font(.system(.footnote, weight: .semibold))
    .foregroundStyle(.white)
    // A toast is a glance: past the first accessibility size it would cover what it speaks of.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .padding(.leading, ScreenSize.isCompact ? 10 : 12)
    .frame(minHeight: 34)
    .glassEffect(.regular.tint(.black.opacity(0.55)), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
    // With a button, VoiceOver reaches it on its own; without, the pill reads as one line.
    .accessibilityElement(children: notice.action == nil ? .combine : .contain)
    .modifier(SpokenLabel(text: notice.action == nil ? notice.spoken : nil))
    .accessibilityIdentifier("toast")
  }

  /// The message's few words with what VoiceOver says in full on it, where they differ.
  private func message(_ text: String) -> some View {
    Text(text).accessibilityLabel(notice.spoken ?? text)
  }

  private var icon: some View {
    Image(systemName: symbol)
      .foregroundStyle(notice.kind == .error ? Theme.danger : .white)
      .symbolEffect(.bounce, value: notice.id)
      .accessibilityHidden(true)
  }

  @ViewBuilder private var detail: some View {
    if let detail = notice.detail, !typeSize.isAccessibilitySize {
      Text(detail)
        .font(.caption2)
        .foregroundStyle(.white.opacity(0.72))
        .lineLimit(1)
    }
  }

  /// One line: the message (whole, or its short form), then the button.
  private func besideButton(_ message: String, _ action: Notice.Action) -> some View {
    HStack(spacing: 6) {
      // On 40 and 41 mm a button beside the message leaves it no room for the symbol as well.
      if !ScreenSize.isCompact { icon }
      VStack(alignment: .leading, spacing: 0) {
        self.message(message).lineLimit(1)
        if notice.spoken == nil { detail } else { detail.accessibilityHidden(true) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      button(action)
    }
    .padding(.trailing, 5)
    .padding(.vertical, 5)
  }

  /// The whole message on as many lines as it takes, the button across the pill below it.
  private func aboveButton(_ action: Notice.Action) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        icon
        VStack(alignment: .leading, spacing: 0) {
          message(notice.message).fixedSize(horizontal: false, vertical: true)
          if notice.spoken == nil { detail } else { detail.accessibilityHidden(true) }
        }
      }
      button(action, fill: true)
    }
    .padding(.trailing, ScreenSize.isCompact ? 8 : 10)
    .padding(.vertical, 8)
  }

  private func button(_ action: Notice.Action, fill: Bool = false) -> some View {
    Button {
      action.perform()
      Haptics.tap()
      dismiss()
    } label: {
      Text(action.title)
        .font(.system(.footnote, weight: .bold))
        .foregroundStyle(Theme.onAccent)
        .lineLimit(1)
        .fixedSize()
        .padding(.horizontal, ScreenSize.isCompact ? 8 : 10)
        .padding(.vertical, 5)
        .frame(maxWidth: fill ? .infinity : nil)
        .background(Theme.accent, in: Capsule())
    }
    .buttonStyle(PlainRowStyle())
    .accessibilityIdentifier("toastAction")
  }
}

/**
 * Offers its content two lines' height at the width it gets (measured on a hidden two-line
 * probe in the same font), so a `ViewThatFits(in: .vertical)` inside takes the first text that
 * is whole within two lines.
 */
private struct WithinTwoLines<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    ProbeHeightLayout {
      Text(verbatim: "A\nA").hidden().accessibilityHidden(true)
      content
    }
  }
}

/// Lays out its second view in the height its first (a probe) takes at the same width.
private struct ProbeHeightLayout: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard subviews.count == 2 else { return .zero }
    return subviews[1].sizeThatFits(offer(proposal.width, subviews))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard subviews.count == 2 else { return }
    let offer = offer(bounds.width, subviews)
    subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: nil))
    subviews[1].place(at: bounds.origin, proposal: offer)
  }

  private func offer(_ width: CGFloat?, _ subviews: Subviews) -> ProposedViewSize {
    // A point to spare, so a text exactly two lines high still counts as fitting.
    ProposedViewSize(width: width, height: subviews[0].sizeThatFits(ProposedViewSize(width: width, height: nil)).height + 1)
  }
}

/// A label in place of the combined one, when there is one.
private struct SpokenLabel: ViewModifier {
  let text: String?

  func body(content: Content) -> some View {
    if let text { content.accessibilityLabel(text) } else { content }
  }
}

/**
 * Behind a toast at the foot of a screen: the band it keeps, blurred and darkened, rising from a
 * soft edge rather than a line, so what lies there (a list's last rows) fades away under the pill
 * while the page's own colours stay. Solid black with Reduce Transparency.
 */
struct ToastScrim: View {
  /// The toast's band, from the screen's foot to a little above the pill.
  let band: CGFloat
  /// How far above the band the scrim fades in.
  var fade: CGFloat = 24
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

  var body: some View {
    let height = max(0, band) + fade
    let edge = fade / max(1, height)
    ZStack {
      if reduceTransparency {
        Color.black
      } else {
        Rectangle().fill(.ultraThinMaterial)
        LinearGradient(colors: [.black.opacity(0.25), .black.opacity(0.6)], startPoint: .top, endPoint: .bottom)
      }
    }
    .mask {
      LinearGradient(stops: [
        .init(color: .clear, location: 0),
        .init(color: .black.opacity(0.75), location: edge * 0.7),
        .init(color: .black, location: edge),
        .init(color: .black, location: 1),
      ], startPoint: .top, endPoint: .bottom)
    }
    .frame(height: height)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/**
 * Fades a list's foot into what sits below it (Up next's toast, the lyrics' Now button), rather
 * than cutting a line off or drawing under it: the list ends `band` points above its bottom edge,
 * fading out over `fade`. Past its other edges it draws as far as it likes (under the clock),
 * and while not `active` its foot too (under the bezel).
 */
struct ToastFadeMask: ViewModifier {
  var active: Bool
  var band: CGFloat = 0
  var fade: CGFloat = 26

  func body(content: Content) -> some View {
    let height = max(0, band) + max(0, fade)
    if active && height > 0 {
      content.mask {
        VStack(spacing: 0) {
          Color.black
          LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom)
            .frame(height: max(0, fade))
          Color.clear.frame(height: max(0, band))
        }
        .padding(EdgeInsets(top: -2000, leading: -2000, bottom: 0, trailing: -2000))
      }
    } else {
      content
    }
  }
}

/**
 * Fades a list out where its rows rise above their resting place, under the bar at its top (the
 * clock and the buttons beside it), instead of drawing them under the buttons: for a list over
 * a cover backdrop (Up next), where the system's own edge has nothing to fade to and a heading
 * would read under the X. The list's frame starts under the bar while its rows scroll on up
 * beneath it, so the fade sits just above the frame's top and the rows at rest are untouched.
 * Only at accessibility text sizes, where the buttons and the rows are large; at the others the
 * system's soft edge under the clock is enough.
 */
struct BarFadeMask: ViewModifier {
  var fade: CGFloat = 14
  @Environment(\.dynamicTypeSize) private var typeSize

  func body(content: Content) -> some View {
    if typeSize.isAccessibilitySize && fade > 0 {
      content.mask {
        VStack(spacing: 0) {
          LinearGradient(colors: [.black.opacity(0), .black], startPoint: .top, endPoint: .bottom).frame(height: fade)
          Color.black
        }
        .padding(EdgeInsets(top: -fade, leading: -2000, bottom: -2000, trailing: -2000))
      }
    } else {
      content
    }
  }
}
