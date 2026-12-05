import SwiftUI

/**
 * Playing Next. A working stub until the designed page replaces it: shuffle, repeat and
 * autoplay, what plays, and the queue's parts; tap to jump, swipe to remove. Shown in the
 * sheet over Now Playing (`navigator.openPlayer(.queue)`).
 */
struct QueueView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    let snapshot = app.snapshot
    let session = snapshot.session
    List {
      HStack(spacing: 6) {
        QueueToggle(symbol: "shuffle", label: "Shuffle", on: session.shuffle) { app.setShuffle(!session.shuffle) }
        QueueToggle(symbol: session.repeat == .one ? "repeat.1" : "repeat", label: "Repeat", on: session.repeat != .off) {
          app.setRepeat(session.repeat == .off ? .all : session.repeat == .all ? .one : .off)
        }
        QueueToggle(symbol: "infinity", label: "Autoplay", on: session.autoplay) { app.setAutoplay(!session.autoplay) }
      }
      .listRowBackground(Color.clear)
      if let current = session.current, let summary = app.summary(of: current) {
        SongRow(track: summary)
      }
      entries(snapshot.queue.manual, title: "Next in Queue")
      entries(snapshot.queue.queue, title: session.context?.title.map { "Next from \($0)" } ?? "Next")
      if session.autoplay { entries(snapshot.queue.autoplayQueue, title: "Autoplay") }
    }
  }

  @ViewBuilder
  private func entries(_ list: [QueueEntry], title: String) -> some View {
    if !list.isEmpty {
      Section(title) {
        ForEach(list.prefix(100)) { entry in
          Button { app.jump(to: entry.id) } label: {
            if let summary = app.summary(of: entry) { SongRow(track: summary) } else { Text("Loading…").foregroundStyle(Theme.secondary) }
          }
          .swipeActions { Button(role: .destructive) { app.removeFromQueue(entry.id) } label: { Label("Remove", systemImage: "minus.circle") } }
        }
      }
    }
  }
}

private struct QueueToggle: View {
  let symbol: String
  let label: String
  let on: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(on ? .black : .white)
        .frame(maxWidth: .infinity, minHeight: 30)
        .glassEffect(on ? .regular.tint(.white.opacity(0.9)).interactive() : .regular.interactive(), in: Capsule())
        .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
    .accessibilityValue(on ? "On" : "Off")
  }
}
