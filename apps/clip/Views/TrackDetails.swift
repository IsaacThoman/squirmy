import SwiftUI

/// Credits belong to the chosen song. Track Info follows the host's current song.
struct JamTrackSheetView: View {
  let sheet: JamTrackSheet
  let browse: (JamPage?) -> Void
  @EnvironmentObject private var client: JamClient
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.dismiss) private var dismiss

  private var title: String {
    switch sheet {
    case .credits: "Credits"
    case .info: "Track Info"
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        switch sheet {
        case .credits(let song):
          summary(song, subtitle: song.artistCredit)
          creditRows(song.credits)
        case .info:
          if let song = client.currentSummary {
            summary(song, subtitle: [song.artistCredit, song.album?.title].compactMap { $0 }
              .filter { !$0.isEmpty }.joined(separator: " · "))
            if let device = client.live?.deviceName {
              Section("Playing On") { JamFact(label: "Device", value: device) }
            }
            JamAudioFacts(song: song).id(client.live?.state.current?.id)
          } else if client.live?.state.current != nil {
            JamTrackLoading()
          } else {
            Text("Not Playing").foregroundStyle(.secondary)
          }
        }
      }
      .listSectionSpacing(.compact)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) { Button(role: .close) { dismiss() } }
      }
    }
    .presentationDetents([.fraction(0.5), .large])
    .presentationDragIndicator(.visible)
    .presentationBackground(Color(uiColor: .systemGroupedBackground))
    .tint(.primary)
  }

  private func summary(_ song: TrackSummary, subtitle: String) -> some View {
    Section {
      HStack(spacing: 12) {
        JamCover(artwork: song.album?.artwork, radius: 8).frame(width: 48, height: 48)
        VStack(alignment: .leading, spacing: 2) {
          Text(song.title).font(.headline)
          Text(subtitle).font(.subheadline).foregroundStyle(.secondary)
        }
        .lineLimit(type.isAccessibilitySize ? nil : 2)
      }
    }
  }

  /// As in client-core's creditGroups, keep the order in which the roles first appear.
  private func creditRows(_ rows: [JamTrackCredit]) -> some View {
    let groups = Dictionary(grouping: rows, by: \.role)
    let roles = rows.map(\.role).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
    return Section {
      ForEach(roles, id: \.self) { role in
        ForEach(Array((groups[role] ?? []).enumerated()), id: \.offset) { _, credit in
          let name = [credit.artist.name, credit.instrument].compactMap { $0 }
            .filter { !$0.isEmpty }.joined(separator: " · ")
          Button {
            UISelectionFeedbackGenerator().selectionChanged()
            browse(.artist(credit.artist.id))
            dismiss()
          } label: {
            HStack(spacing: 14) {
              Image(systemName: "music.mic").font(.system(size: 19))
                .foregroundStyle(.secondary).frame(width: 26)
              VStack(alignment: .leading, spacing: 2) {
                Text(name).lineLimit(type.isAccessibilitySize ? nil : 1)
                Text(role.capitalized).font(.subheadline).foregroundStyle(.secondary)
              }
              Spacer(minLength: 8)
            }
            .frame(minHeight: 30).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("\(name), \(role.capitalized)")
        }
      }
    }
  }
}

private struct JamAudioFacts: View {
  let song: TrackSummary
  @EnvironmentObject private var client: JamClient
  @State private var sections: [JamAudioSection]?
  @State private var attempt = 0
  @State private var failed = false

  // Refresh in place when a song becomes ready or moves to another speaker.
  // Changing the queue entry above resets the sheet's facts immediately.
  private struct Request: Equatable {
    let entry: QueueEntry?
    let output: String?
    let format: JamStreamFormat?
    let attempt: Int
  }

  private var request: Request {
    Request(entry: client.live?.state.current, output: client.live?.outputId,
            format: client.live?.streamFormat, attempt: attempt)
  }

  private var note: String? {
    if client.live?.streamFormat != nil { return nil }
    guard let live = client.live, let device = live.deviceName, live.state.playing, live.state.current?.state != .failed else {
      return "Playback details appear once the song plays."
    }
    return "\(device) hasn’t said how it plays this song. It may need an update."
  }

  var body: some View {
    Group {
      if let sections {
        ForEach(Array(sections.enumerated()), id: \.offset) { _, section in
          Section(section.title.capitalized) {
            ForEach(Array(section.rows.enumerated()), id: \.offset) { _, row in
              JamFact(label: row.label, value: row.value)
            }
          }
        }
        if let note {
          Text(note).font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear)
        }
      } else if !failed {
        JamTrackLoading()
      }
      if failed {
        Section {
          Text("Couldn’t load track info.")
          Button("Try Again") {
            failed = false
            attempt += 1
          }
        }
      }
    }
    .task(id: request) {
      failed = false
      guard request.entry?.isPlayable == true, song.playableInJam else {
        sections = []
        return
      }
      do {
        let details = try await client.api.trackDetails(song.id, albumId: song.album?.id)
        guard !Task.isCancelled else { return }
        if details.id == song.id { sections = details.audioSections ?? [] } else { failed = true }
      } catch {
        if !Task.isCancelled { failed = true }
      }
    }
  }
}

private struct JamTrackLoading: View {
  var body: some View {
    ProgressView()
      .accessibilityLabel("Loading track info")
      .frame(maxWidth: .infinity)
      .listRowBackground(Color.clear)
  }
}

private struct JamFact: View {
  let label: String
  let value: String

  var body: some View {
    LabeledContent(label.capitalized) { Text(value).foregroundStyle(.secondary).multilineTextAlignment(.trailing) }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("\(label), \(value)")
  }
}
