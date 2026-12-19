import SwiftUI

/// The currently playing song scrolls with the queue. Only the upcoming
/// lists are shared with guests, never the host's listening history.
struct JamQueue<Header: View>: View {
  let live: JamSnapshot
  let browse: (JamPage?) -> Void
  @ViewBuilder var header: () -> Header
  @EnvironmentObject private var client: JamClient

  var body: some View {
    JamQueueList(live: live, browse: browse) {
      VStack(spacing: 0) {
        header()
        toggles.padding(.horizontal, 24).padding(.top, 1).padding(.bottom, 7)
        if live.visibleCount == 0 {
          RemoteEmpty(title: "Nothing in Queue", symbol: "music.note.list", message: "") {
            Button("Search Music") { browse(nil) }.buttonStyle(.bordered)
          }
        }
      }
    } heading: { list, count in
      heading(list, count).padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 8)
    }
    .mask {
      LinearGradient(stops: [
        .init(color: .white, location: 0.96), .init(color: .clear, location: 1)
      ], startPoint: .top, endPoint: .bottom)
    }
    .buttonStyle(.plain)
    .tint(.white)
  }

  private var toggles: some View {
    let state = live.state
    return HStack(spacing: 10) {
      toggle("Shuffle", icon: "shuffle", on: state.shuffle) {
        client.send(.setShuffle(!state.shuffle, seed: randomSeed()))
      }
      toggle("Repeat", icon: state.repeat == .one ? "repeat.1" : "repeat", on: state.repeat != .off) {
        client.send(.setRepeat(state.repeat == .off ? .all : state.repeat == .all ? .one : .off))
      }
      .accessibilityValue(state.repeat.rawValue)
      toggle("Autoplay", icon: "infinity", on: state.autoplay) {
        client.send(.setAutoplay(!state.autoplay))
      }
    }
    .disabled(!client.connected)
  }

  private func toggle(_ name: String, icon: String, on: Bool, action: @escaping () -> Void) -> some View {
    Button {
      UISelectionFeedbackGenerator().selectionChanged()
      action()
    } label: {
      Image(systemName: icon).font(.system(size: 16, weight: .semibold))
        .foregroundStyle(on ? .black.opacity(0.88) : Color.white)
        .frame(maxWidth: .infinity).frame(height: 36)
        .background(.white.opacity(on ? 1 : 0.16), in: Capsule())
        .frame(height: 44).contentShape(Rectangle())
    }
    .accessibilityLabel(name)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func heading(_ list: UpcomingList, _ count: Int) -> some View {
    let suggestions = list == .autoplayQueue
    return HStack {
      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 5) {
          if suggestions { Image(systemName: "infinity") }
          Text(title(list)).lineLimit(1)
        }
        .font(.headline)
        Text(suggestions ? "Similar music will keep playing" : plural(count, "song"))
          .font(.footnote).foregroundStyle(.white.opacity(0.75))
      }
      Spacer(minLength: 4)
      if list == .manual {
        Button("Clear") { client.send(.clearQueue) }
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(.white.opacity(0.75))
          .frame(minWidth: 44, minHeight: 44)
          .accessibilityLabel("Clear queue")
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .foregroundStyle(.white)
    .frame(minHeight: 44)
  }

  private func title(_ list: UpcomingList) -> String {
    switch list {
    case .manual: "Next in queue"
    case .queue: live.state.context?.title.map { "Next from: \($0)" } ?? "Next up"
    case .autoplayQueue: "Autoplay"
    }
  }
}

struct JamQueueRow: View {
  let live: JamSnapshot
  let entry: QueueEntry
  let list: UpcomingList
  let browse: (JamPage?) -> Void
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var trackStore: JamTrackStore
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let track = trackStore.summary(entry)
    let available = entry.isPlayable && track?.playableInJam != false
    let added = list == .manual ? live.members.first { $0.userId == entry.addedBy }?.name : nil
    let subtitle = !available ? "Unavailable" : entry.state == .preparing ? "Preparing song…" : track?.artistCredit
    HStack(spacing: 0) {
      Button { client.send(.playQueueEntry(entryId: entry.id)) } label: {
        HStack(spacing: 12) {
          JamCover(artwork: track?.album?.artwork).frame(width: 48, height: 48)
          VStack(alignment: .leading, spacing: 2) {
            Text(track?.title ?? "Loading…").font(.body)
              .minimumScaleFactor(0.94)
              .foregroundStyle(.white.opacity(available ? 1 : 0.6))
            if let subtitle {
              Text(subtitle).font(.subheadline).foregroundStyle(.white.opacity(available ? 0.75 : 0.56))
            }
            if let added { Text("Added by \(added)").font(.caption).foregroundStyle(.white.opacity(0.65)) }
          }
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
          .multilineTextAlignment(.leading)
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .disabled(!available)
      .contextMenu { options(track: track, available: available) }
      .accessibilityAction(named: "Remove") { remove() }
      if let track { JamHeart(item: .track(track)).foregroundStyle(.white.opacity(0.75)) }
    }
    .padding(.vertical, 4)
    .task(id: client.summaryRequest(entry)) { client.request(entry) }
    .accessibilityAction(named: "Move Up") { step(down: false) }
    .accessibilityAction(named: "Move Down") { step(down: true) }
  }

  @ViewBuilder private func options(track: TrackSummary?, available: Bool) -> some View {
    if available {
      Button { client.send(.playQueueEntry(entryId: entry.id)) } label: { Label("Play", systemImage: "play.fill") }
      if live.queue?.manual.first?.id != entry.id {
        Button { client.queue(entry, in: list, placement: .next) } label: {
          Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
        }
      }
      if live.queue?.manual.last?.id != entry.id {
        Button { client.queue(entry, in: list, placement: .last) } label: { Label("Add to Queue", systemImage: "text.append") }
      }
    }
    Section {
      if destination(down: false) != nil {
        Button { step(down: false) } label: { Label("Move Up", systemImage: "arrow.up") }
      }
      if destination(down: true) != nil {
        Button { step(down: true) } label: { Label("Move Down", systemImage: "arrow.down") }
      }
      if list != .manual {
        Button { client.move(entry, to: .manual, index: 0) } label: { Label("Move to Next", systemImage: "text.insert") }
      } else if live.queue?.queue.isEmpty == false {
        Button { client.move(entry, to: .queue, index: 0) } label: { Label("Move to Up Next", systemImage: "text.insert") }
      }
      removeButton
    }
    if let track { Section { JamSaveActions(item: .track(track), tracks: [track]) } }
    if let album = track?.album {
      Button { browse(.album(album.id)) } label: { Label("Go to Album", systemImage: "square.stack") }
    }
    if let artist = track?.primaryArtist {
      Button { browse(.artist(artist.id)) } label: { Label("Go to Artist", systemImage: "music.mic") }
    }
  }

  private var removeButton: some View {
    Button(role: .destructive, action: remove) { Label("Remove", systemImage: "trash") }
  }

  private func remove() { client.send(.removeFromQueue(entryId: entry.id)) }

  private func destination(down: Bool) -> JamQueueDestination? {
    JamQueueDestination.step(entryID: entry.id, from: list, down: down, in: live)
  }

  private func step(down: Bool) {
    if let target = destination(down: down) { client.move(entry, to: target.list, index: target.index) }
  }
}
