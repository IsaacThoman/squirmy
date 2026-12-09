import SwiftUI

/**
 * The round button at the top right of every browsing screen that opens Now Playing: bars
 * that move while something plays (dots when paused) inside a ring of the song's progress.
 * Add it with `.nowPlayingButton()`; the root does that for every screen it pushes.
 */
struct NowPlayingButton: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    let session = app.snapshot.session
    let remoteOffline = !app.playsHere && (app.connection != .online || app.disconnectedOutput != nil)
    let summary = remoteOffline ? nil : session.current.flatMap { app.summary(of: $0) }
    let playing = app.playingNow
    let hasCurrent = session.current != nil && !remoteOffline
    Button { navigator.openPlayer() } label: {
      ZStack {
        if hasCurrent {
          if playing && !dimmed {
            TimelineView(.periodic(from: .now, by: 1)) { _ in
              let progress = app.progress()
              ProgressRing(progress: progress, lineWidth: 2, color: .white, track: .white.opacity(0.22))
            }
          } else {
            ProgressRing(progress: app.progress(), lineWidth: 2, color: .white, track: .white.opacity(0.22))
          }
        } else {
          Circle().stroke(.white.opacity(0.22), style: StrokeStyle(lineWidth: 2, dash: [2, 3]))
        }
        EqualizerBars(playing: playing, color: !hasCurrent ? .white.opacity(0.5) : Theme.accent)
          .frame(width: 14, height: 13)
      }
      .frame(width: 29, height: 29)
      // The toolbar sizes its glass from the label: laid out smaller, the glass matches the back
      // button's (as Apple's does), the ring hugs its edge, and a centred title such as
      // "Settings" keeps its room on a 40 mm watch.
      .padding(-4)
    }
    .accessibilityLabel("Now Playing")
    .accessibilityValue(summary.map { "\($0.title), \($0.artistCredit), \(playing ? "playing" : "paused")" } ?? "Nothing playing")
    .accessibilityIdentifier("nowPlayingButton")
  }
}

extension View {
  /// Puts the Now Playing button at the top right.
  func nowPlayingButton() -> some View {
    toolbar {
      ToolbarItem(placement: .topBarTrailing) { NowPlayingButton() }
    }
  }
}

extension AppModel {
  /// How far through the current song, 0–1. Poll it (a `TimelineView`).
  func progress() -> Double {
    guard let current = snapshot.session.current, current.durationMs > 0 else { return 0 }
    return min(1, max(0, positionMs() / Double(current.durationMs)))
  }
}
