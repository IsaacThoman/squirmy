import SwiftUI

/**
 * Lyrics. A working stub until the designed page replaces it: synced lines with the current
 * one highlighted (tap to seek), else the plain text. Shown in the sheet over Now Playing.
 */
struct LyricsView: View {
  @Environment(AppModel.self) private var app
  @State private var lyrics = Loader<Lyrics>()

  var body: some View {
    let trackId = app.snapshot.session.current?.trackId
    ScrollView {
      if let value = lyrics.value, value.isSynced {
        TimelineView(.periodic(from: .now, by: 0.5)) { _ in
          let index = value.lineIndex(at: app.positionMs()) ?? -1
          VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(value.lines.enumerated()), id: \.offset) { offset, line in
              Text(line.text)
                .font(.headline)
                .foregroundStyle(offset == index ? .white : .white.opacity(0.4))
                .onTapGesture { app.seek(to: Double(line.startMs)) }
            }
          }
        }
      } else if let plain = lyrics.value?.plain {
        Text(plain).font(.body)
      } else if lyrics.value?.instrumental == true {
        EmptyStateView(title: "Instrumental", symbol: "pianokeys")
      } else if lyrics.error != nil {
        EmptyStateView(title: "No lyrics", message: "This song has no lyrics yet.", symbol: "quote.bubble")
      } else {
        ProgressView()
      }
    }
    .task(id: trackId) {
      if let trackId { await lyrics.load(app, .lyrics(trackId)) }
    }
  }
}
