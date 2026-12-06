import SwiftUI

/**
 * The pill that confirms an action ("♥ Saved to library", "Playing next"), like Apple's
 * "★ Favorited": it rises over the top layer for two seconds, with a button when the notice
 * has one ("Undo", then four and a half). It shows `app.notice` and clears it. VoiceOver reads
 * it. Every presentation layer has one (`presentationLayer()`), at the bottom of the screen
 * or, on Now Playing, at the top over the cover, where it never hides the title or the
 * transport (Up next, the page below, has it at the bottom again). Screens only set `app.notice`.
 */
struct ToastOverlay: View {
  var edge: VerticalEdge = .bottom
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var shown: Notice?
  @State private var hide: Task<Void, Never>?

  var body: some View {
    ZStack {
      if let shown {
        ToastPill(notice: shown) { dismiss() }
          .transition(transition)
          .id(shown.id)
          .onTapGesture { dismiss() }
      }
    }
    .padding(edge == .top ? .top : .bottom, 2)
    .padding(.horizontal, ScreenSize.isCompact ? 3 : 6)
    .animation(Motion.arrive(reduceMotion), value: shown)
    .onChange(of: app.notice, initial: true) { _, notice in
      guard let notice else { return }
      app.notice = nil
      show(notice)
    }
  }

  private var transition: AnyTransition {
    if reduceMotion { return .opacity }
    // At the top it grows in place: sliding from the screen's edge would carry it over Now
    // Playing's X and "…", and a tap meant for them would dismiss the toast instead.
    if edge == .top { return .opacity.combined(with: .scale(scale: 0.8, anchor: .top)) }
    return .move(edge: .bottom).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .bottom))
  }

  private func show(_ notice: Notice) {
    shown = notice
    let spoken = notice.action.map { "\(notice.message). \($0.title) available." } ?? notice.message
    AccessibilityNotification.Announcement(spoken).post()
    hide?.cancel()
    hide = Task {
      try? await Task.sleep(for: .seconds(notice.action != nil ? 4.5 : notice.kind == .error ? 3.2 : 2.2))
      guard !Task.isCancelled else { return }
      dismiss()
    }
  }

  private func dismiss() {
    hide?.cancel()
    shown = nil
  }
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
    // At accessibility sizes the button goes under the message, which then has the pill's width.
    let stacked = notice.action != nil && typeSize.isAccessibilitySize
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
    layout {
      HStack(spacing: 6) {
        // On 40 and 41 mm a button beside the message leaves it too little room to keep its symbol
        // as well: "Removed" would break as "Re-moved".
        if notice.action == nil || stacked || !ScreenSize.isCompact {
          Image(systemName: symbol)
            .foregroundStyle(notice.kind == .error ? Theme.danger : .white)
            .symbolEffect(.bounce, value: notice.id)
        }
        Text(notice.message)
          .lineLimit(stacked ? 4 : 3)
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: notice.action == nil ? nil : .infinity, alignment: .leading)
      }
      if let action = notice.action {
        Button {
          action.perform()
          Haptics.tap()
          dismiss()
        } label: {
          Text(action.title)
            .font(.system(.footnote, weight: .bold))
            .foregroundStyle(Theme.onAccent)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .frame(maxWidth: stacked ? .infinity : nil)
            .background(Theme.accent, in: Capsule())
        }
        .buttonStyle(PlainRowStyle())
        .accessibilityIdentifier("toastAction")
      }
    }
    .font(.system(.footnote, weight: .semibold))
    .foregroundStyle(.white)
    // Tighter on the small watches, where a short message then stays on one line.
    .padding(.leading, ScreenSize.isCompact ? 10 : 14)
    .padding(.trailing, notice.action == nil || stacked ? (ScreenSize.isCompact ? 10 : 14) : 6)
    .padding(.vertical, notice.action == nil || stacked ? 10 : 6)
    // A capsule on one line, a rounded card when the message wraps.
    .glassEffect(.regular.tint(.black.opacity(0.5)), in: RoundedRectangle(cornerRadius: 19, style: .continuous))
    // With a button, VoiceOver reaches it on its own; without, the pill reads as one line.
    .accessibilityElement(children: notice.action == nil ? .combine : .contain)
    .accessibilityIdentifier("toast")
  }
}
