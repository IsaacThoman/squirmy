import SwiftUI

struct JamQueue: View {
  let live: JamSnapshot
  let browse: (JamPage?) -> Void
  @EnvironmentObject private var client: JamClient
  @State private var clearing = false

  var body: some View {
    let queue = live.queue ?? SessionQueue()
    let total = live.visibleCount
    List {
      Section {
        HStack {
          Text(plural(total, "song")).font(.subheadline).foregroundStyle(.secondary)
          Spacer()
          if let commandID = client.undoID {
            Button { client.send(.undo(commandId: commandID)) } label: {
              Label("Undo", systemImage: "arrow.uturn.backward").font(.subheadline.weight(.medium))
            }
          }
          Button { client.send(.setAutoplay(!live.state.autoplay)) } label: {
            Image(systemName: "infinity")
              .font(.body.bold())
              .frame(width: 38, height: 32)
              .foregroundStyle(live.state.autoplay ? .white : Color.secondary)
              .background(live.state.autoplay ? Color.jamAccent : Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
              .frame(width: 48, height: 44)
          }
          .accessibilityLabel("Autoplay")
          .accessibilityValue(live.state.autoplay ? "On" : "Off")
        }
        .buttonStyle(.borderless)
        .listRowSeparator(.hidden)
      }
      ForEach(live.visibleLists, id: \.self) { list in
        let entries = list.entries(in: queue)
        if !entries.isEmpty {
          Section {
            ForEach(entries) { entry in
              row(entry, list: list, queue: queue)
            }
            .onMove { indices, destination in
              guard let index = indices.first, entries.indices.contains(index) else { return }
              let target = destination > index ? destination - 1 : destination
              if target != index { client.move(entries[index], to: list, index: target) }
            }
          } header: {
            HStack {
              Text(title(list)).font(.title3.bold()).foregroundStyle(.primary)
              Spacer()
              if list == .manual {
                Button("Clear") { clearing = true }.font(.subheadline.weight(.medium))
              }
            }
            .textCase(nil)
          }
        }
      }
    }
    .listStyle(.plain)
    .overlay {
      if total == 0 {
        RemoteEmpty(title: "Nothing in Queue", symbol: "music.note.list",
                    message: "Search for a song and choose Play Next or Add to Queue.") {
          Button("Search Music") { browse(nil) }.buttonStyle(.borderedProminent)
        }
        .padding(.top, 44)
      }
    }
    .toolbar {
      if total > 1 { ToolbarItem(placement: .navigationBarLeading) { EditButton() } }
    }
    .confirmationDialog("Clear the songs everyone added?", isPresented: $clearing, titleVisibility: .visible) {
      Button("Clear Queue", role: .destructive) { client.send(.clearQueue) }
      Button("Cancel", role: .cancel) {}
    }
  }

  private func title(_ list: UpcomingList) -> String {
    switch list {
    case .manual: "Next in Queue"
    case .queue: live.state.context?.title.map { "Next from \($0)" } ?? "Up Next"
    case .autoplayQueue: "Autoplay"
    }
  }

  private func row(_ entry: QueueEntry, list: UpcomingList, queue: SessionQueue) -> some View {
    let track = client.summary(entry)
    let available = entry.isPlayable && track?.playableInJam != false
    let added = live.members.first { $0.userId == entry.addedBy }?.name
    let note = !available ? "Unavailable" : entry.state == .preparing ? "Preparing song…" : added.map { "Added by \($0)" }
    return HStack(spacing: 0) {
      Button { client.send(.playQueueEntry(entryId: entry.id)) } label: {
        JamSongLine(track: track, note: note, duration: entry.durationMs)
      }
      .disabled(!available)
      Menu {
        Button { client.send(.playQueueEntry(entryId: entry.id)) } label: {
          Label("Play Now", systemImage: "play.fill")
        }
        .disabled(!available)
        if entry.id != queue.manual.first?.id {
          Button { client.move(entry, to: .manual, index: 0) } label: {
            Label("Move to Next", systemImage: "text.line.first.and.arrowtriangle.forward")
          }
        }
        if entry.id != queue.manual.last?.id {
          Button { client.move(entry, to: .manual, index: queue.manual.count) } label: {
            Label("Move to End of Queue", systemImage: "text.line.last.and.arrowtriangle.forward")
          }
        }
        if list != .queue, !queue.queue.isEmpty {
          Button { client.move(entry, to: .queue, index: 0) } label: {
            Label("Move to Up Next", systemImage: "arrow.up")
          }
        }
        if let album = track?.album {
          Button { browse(.album(album.id)) } label: { Label("Go to Album", systemImage: "square.stack") }
        }
        if let artist = track?.primaryArtist {
          Button { browse(.artist(artist.id)) } label: { Label("Go to Artist", systemImage: "person.crop.circle") }
        }
        remove(entry)
      } label: {
        Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .menuOrder(.fixed)
      .accessibilityLabel("Options for \(track?.title ?? "song")")
    }
    .buttonStyle(.plain)
    .onAppear { client.request(entry) }
    .swipeActions { remove(entry) }
    .accessibilityAction(named: "Remove") { client.send(.removeFromQueue(entryId: entry.id)) }
  }

  private func remove(_ entry: QueueEntry) -> some View {
    Button(role: .destructive) { client.send(.removeFromQueue(entryId: entry.id)) } label: {
      Label("Remove", systemImage: "trash")
    }
  }
}

struct JamSongLine: View {
  let track: TrackSummary?
  var note: String?
  var duration: Int?
  var number: Int?

  var body: some View {
    HStack(spacing: 12) {
      if let number {
        Text("\(number)").monospacedDigit().foregroundStyle(.secondary).frame(minWidth: 24)
      } else {
        JamCover(artwork: track?.album?.artwork).frame(width: 48, height: 48)
      }
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 4) {
          Text(track?.title ?? "Loading…")
          if track?.explicit == true {
            Image(systemName: "e.square.fill").font(.caption).foregroundStyle(.secondary)
              .accessibilityLabel("Explicit")
          }
        }
        Text(track?.artistCredit ?? " ").font(.subheadline).foregroundStyle(.secondary)
        if let note, !note.isEmpty { Text(note).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
      }
      .lineLimit(1)
      Spacer(minLength: 2)
      if let time = duration ?? track?.durationMs, time > 0 {
        Text(formatDuration(time)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
      }
    }
    .frame(minHeight: 48)
    .contentShape(Rectangle())
  }
}
