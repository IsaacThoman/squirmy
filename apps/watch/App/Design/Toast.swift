import SwiftUI

/**
 * The pill that confirms an action ("♥ Saved to library", "Playing next"), like Apple's
 * "★ Favorited": it rises over the bottom of the top layer for two seconds. It shows
 * `app.notice` and clears it. VoiceOver reads it. Every presentation layer has one
 * (`presentationLayer()`); screens only set `app.notice`.
 */
struct ToastOverlay: View {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var shown: Notice?
  @State private var hide: Task<Void, Never>?

  var body: some View {
    ZStack {
      if let shown {
        ToastPill(notice: shown)
          .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .bottom)))
          .id(shown.id)
          .onTapGesture { dismiss() }
      }
    }
    .padding(.bottom, 2)
    .padding(.horizontal, 6)
    .animation(Motion.arrive(reduceMotion), value: shown)
    .onChange(of: app.notice, initial: true) { _, notice in
      guard let notice else { return }
      app.notice = nil
      show(notice)
    }
  }

  private func show(_ notice: Notice) {
    shown = notice
    AccessibilityNotification.Announcement(notice.message).post()
    hide?.cancel()
    hide = Task {
      try? await Task.sleep(for: .seconds(notice.kind == .error ? 3.2 : 2.2))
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
      Image(systemName: symbol)
        .foregroundStyle(notice.kind == .error ? Theme.danger : .white)
        .symbolEffect(.bounce, value: notice.id)
      Text(notice.message)
        .lineLimit(3)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
    }
    .font(.system(.footnote, weight: .semibold))
    .foregroundStyle(.white)
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
    // A capsule on one line, a rounded card when the message wraps.
    .glassEffect(.regular.tint(.black.opacity(0.45)), in: RoundedRectangle(cornerRadius: 19, style: .continuous))
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("toast")
  }
}
