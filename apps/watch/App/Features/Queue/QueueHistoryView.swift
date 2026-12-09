import SwiftUI

/**
 * What already played, newest first: what lies behind the song playing in this list
 * ("Previous from: <it>"), then the rest of the history. A tap plays a song again and goes back
 * to Now Playing; Clear
 * forgets the history, after asking. Pushed from Playing Next's clock button.
 */
struct QueueHistoryView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dismiss) private var dismiss
  @State private var confirmClear = false
  @State private var behind: (history: [QueueEntry], previous: [QueueEntry]) = ([], [])

  var body: some View {
    let previous = behind.previous.reversed()
    let history = behind.history.suffix(150).reversed()

    List {
      if previous.isEmpty && history.isEmpty {
        EmptyStateView(title: "No history yet", message: "Songs you play show here.", symbol: "clock.arrow.circlepath")
          .listRowBackground(Color.clear)
      }
      if !previous.isEmpty {
        QueueHeader(title: QueuePart.previous.title(app.snapshot.session.context))
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 0, trailing: 8))
        rows(previous, part: .previous)
      }
      if !history.isEmpty {
        // The page is called History: the rest of it needs a heading only under "Previous from".
        if !previous.isEmpty {
          QueueHeader(title: "Earlier")
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 10, leading: 12, bottom: 0, trailing: 8))
        }
        rows(history, part: .history)
        Button(role: .destructive) { confirmClear = true } label: {
          Label("Clear history", systemImage: "trash").font(.footnote.weight(.semibold)).frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 4, trailing: 8))
        .accessibilityIdentifier("queue-clear-History")
      }
    }
    .listStyle(.plain)
    .environment(\.queuePalette, app.playerPalette)
    .environment(\.defaultMinListRowHeight, 10)
    .navigationTitle("History")
    .toolbarForegroundStyle(Theme.text, for: .navigationBar)
    .largeTextScrollEdge()
    .onChange(of: app.queueRevision, initial: true) { previous, revision in
      let queue = app.snapshot.queue
      withAnimation(previous == revision ? nil : Motion.snappy(reduceMotion)) {
        behind = queueBehind(history: queue.history, playedInCycle: queue.playedInCycle)
      }
    }
    .confirmationDialog("Clear your listening history?", isPresented: $confirmClear, titleVisibility: .visible) {
      Button("Clear history", role: .destructive) {
        app.clearHistory()
        Haptics.success()
      }
      Button("Cancel", role: .cancel) {}
    }
    .accessibilityIdentifier("queue-history-page")
  }

  private func rows<Entries: RandomAccessCollection>(_ entries: Entries, part: QueuePart) -> some View where Entries.Element == QueueEntry {
    ForEach(entries.enumerated(), id: \.element.id) { index, entry in
      let summary = app.summary(of: entry)
      let playable = app.canPlay(entry, summary: summary)
      TapRow(action: {
        guard playable else { return Haptics.failure() }
        app.jump(to: entry.id)
        Haptics.start()
        // Back from History to Now Playing, which plays it.
        dismiss()
        navigator.showNowPlaying()
      }) {
        QueueRow(entry: entry, summary: summary, current: false, playing: false, playable: playable)
      }
      .listRowBackground(QueueRowBackground(current: false))
      .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 8))
      .accessibilityHint("Plays it again")
      .accessibilityIdentifier("queue-\(part.rawValue)-\(index)")
      .swipeActions(edge: .trailing) {
        if let summary {
          Button { navigator.showMenu(.track(summary)) } label: { Label("More", systemImage: "ellipsis") }
            .tint(Theme.surface)
        }
      }
    }
  }
}
