import SwiftUI

/**
 * The pill that confirms an action ("♥ Saved to library", "Playing next"), like Apple's
 * "★ Favorited". It shows `app.notice` for two seconds (four and a half with a button such as
 * "Undo"), then clears it; VoiceOver reads it. Screens only set `app.notice`. Each layer shows it
 * in one place kept for it, where it never lies over text or a cover:
 *
 * - Now Playing: in the transport's place, which steps aside while it shows (Apple's sits there too);
 * - Up next: at its foot, the list ending above it;
 * - a detail page's first screen: in the place of its bottom row (Play, the title and the "…");
 * - anywhere else: at the foot of the screen.
 *
 * It keeps to one line (two for an error or a note), taking the message's short form where one
 * line has no room, and stops growing at the first accessibility text size.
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
    let spoken = notice.action.map { "\(notice.message). \($0.title) available." } ?? notice.message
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
    HStack(spacing: 6) {
      // On 40 and 41 mm a button beside the message leaves it no room for the symbol as well.
      if notice.action == nil || !ScreenSize.isCompact {
        Image(systemName: symbol)
          .foregroundStyle(notice.kind == .error ? Theme.danger : .white)
          .symbolEffect(.bounce, value: notice.id)
          .accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 0) {
        // The whole message on one line, else its short form, else the message shrunk a little.
        ViewThatFits(in: .horizontal) {
          Text(notice.message).lineLimit(1)
          if let short = notice.short { Text(short).lineLimit(1) }
          // Two lines rather than a cut-off word; beside a button, one (those all have a short form).
          Text(notice.message).lineLimit(notice.action == nil ? 2 : 1).minimumScaleFactor(0.8).fixedSize(horizontal: false, vertical: true)
        }
        if let detail = notice.detail, !typeSize.isAccessibilitySize {
          Text(detail)
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.72))
            .lineLimit(1)
        }
      }
      .frame(maxWidth: notice.action == nil ? nil : .infinity, alignment: .leading)
      if let action = notice.action {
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
            .background(Theme.accent, in: Capsule())
        }
        .buttonStyle(PlainRowStyle())
        .accessibilityIdentifier("toastAction")
      }
    }
    .font(.system(.footnote, weight: .semibold))
    .foregroundStyle(.white)
    // A toast is a glance: past the first accessibility size it would cover what it speaks of.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .padding(.leading, ScreenSize.isCompact ? 10 : 12)
    .padding(.trailing, notice.action == nil ? (ScreenSize.isCompact ? 10 : 12) : 5)
    .padding(.vertical, notice.action == nil ? 8 : 5)
    .frame(minHeight: 34)
    .glassEffect(.regular.tint(.black.opacity(0.55)), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
    // With a button, VoiceOver reaches it on its own; without, the pill reads as one line.
    .accessibilityElement(children: notice.action == nil ? .combine : .contain)
    .accessibilityIdentifier("toast")
  }
}
