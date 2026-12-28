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
          let roleTitle = TrackDetailText.titleCase(role)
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
                Text(roleTitle).font(.subheadline).foregroundStyle(.secondary)
              }
              Spacer(minLength: 8)
            }
            .frame(minHeight: 30).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("\(name), \(roleTitle)")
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
  @State private var activeRequest: UUID?

  // Refresh in place when a song becomes ready or moves to another speaker.
  // Changing the queue entry above resets the sheet's facts immediately.
  private struct Request: Equatable {
    let songID: String
    let albumID: String?
    let entry: QueueEntry?
    let output: String?
    let format: JamStreamFormat?
    let attempt: Int
  }

  private var request: Request {
    Request(songID: song.id, albumID: song.album?.id, entry: client.live?.state.current,
            output: client.live?.outputId, format: client.live?.streamFormat, attempt: attempt)
  }

  private var note: String? {
    if client.live?.streamFormat != nil { return nil }
    guard let live = client.live else {
      return "No active playback device. Playback details appear once the song plays."
    }
    if live.state.current?.state == .failed {
      return "Playback details aren’t available because this song couldn’t be played."
    }
    if live.state.current?.blocked == true || !song.playableInJam {
      return "Playback details aren’t available for this song."
    }
    guard let device = live.deviceName else {
      return "No active playback device. Playback details appear once the song plays."
    }
    if live.state.current?.state == .preparing {
      return "Preparing the song… Playback details appear once it plays."
    }
    if !live.state.playing {
      return "Playback details appear once the song plays."
    }
    if live.state.stalled {
      return "Loading the song… Playback details appear once it plays."
    }
    return "\(device) hasn’t said how it plays this song. It may need an update."
  }

  var body: some View {
    Group {
      if let sections {
        ForEach(Array(sections.enumerated()), id: \.offset) { _, section in
          Section(TrackDetailText.titleCase(section.title)) {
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
      let token = UUID()
      activeRequest = token
      failed = false
      guard request.entry?.isPlayable == true, song.playableInJam else {
        sections = []
        return
      }
      do {
        let details = try await client.api.trackDetails(request.songID, albumId: request.albumID)
        guard !Task.isCancelled, activeRequest == token else { return }
        // Merged recordings redirect to their canonical ID; accept valid server answers for this request.
        sections = details.audioSections ?? []
      } catch {
        if !Task.isCancelled, activeRequest == token { failed = true }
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
    let title = TrackDetailText.titleCase(label)
    LabeledContent(title) { Text(value).foregroundStyle(.secondary).multilineTextAlignment(.trailing) }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("\(title), \(value)")
  }
}

private enum TrackDetailText {
  private static let acronyms: Set<String> = [
    "BPM", "LUFS", "FLAC", "ALAC", "AAC", "MP3", "DSD", "PCM", "ISRC",
    "WAV", "AIFF", "OGG", "OPUS", "DSP", "DJ", "MC", "EQ", "CD", "LP",
    "EP", "ID", "M4A", "MP4", "DTS", "MQA", "RMS", "SNR", "LFE",
  ]

  static func titleCase(_ text: String) -> String {
    var result = ""
    result.reserveCapacity(text.count)
    var index = text.startIndex
    while index < text.endIndex {
      let character = text[index]
      if character.isLetter || character.isNumber {
        let start = index
        while index < text.endIndex {
          let current = text[index]
          if current.isLetter || current.isNumber {
            index = text.index(after: index)
          } else if current == "'" || current == "’" {
            let next = text.index(after: index)
            if next < text.endIndex, text[next].isLetter {
              index = next
            } else {
              break
            }
          } else {
            break
          }
        }
        result += formatWord(text[start..<index])
      } else {
        result.append(character)
        index = text.index(after: index)
      }
    }
    return result
  }

  private static func formatWord(_ word: Substring) -> String {
    let upper = word.uppercased()
    if acronyms.contains(upper) { return upper }
    let letters = word.filter(\.isLetter)
    if letters.count >= 2, letters.allSatisfy(\.isUppercase) { return String(word) }
    if word.dropFirst().contains(where: \.isUppercase) { return String(word) }
    guard let first = word.first else { return "" }
    return first.uppercased() + word.dropFirst().lowercased()
  }
}
