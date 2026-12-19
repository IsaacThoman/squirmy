import SwiftUI

/// Both accessory layouts use the same artwork, title and swipe behaviour
/// as MiniPlayerContent. The guest never registers a playback device.
struct JamMiniPlayer: View {
  let live: JamSnapshot
  let visible: Bool
  let session: () -> Void
  let expand: () -> Void

  var body: some View {
    if #available(iOS 26, *) {
      NativeAccessory(player: self)
    } else {
      content(compact: false, cover: 42)
    }
  }

  @available(iOS 26, *)
  private struct NativeAccessory: View {
    let player: JamMiniPlayer
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    var body: some View {
      let inline = placement == .inline
      player.content(compact: inline, cover: inline ? 28 : 36)
    }
  }

  private func content(compact: Bool, cover: CGFloat) -> some View {
    MiniContent(live: live, visible: visible, compact: compact, cover: cover, session: session, expand: expand)
  }
}

private struct MiniContent: View {
  let live: JamSnapshot
  let visible: Bool
  let compact: Bool
  let cover: CGFloat
  let session: () -> Void
  let expand: () -> Void
  @EnvironmentObject private var client: JamClient
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let track = client.currentSummary
    let title = track?.title ?? (live.state.current == nil ? "Not Playing" : "")
    let detail = client.confirmation ?? track?.artistCredit
    HStack(spacing: 0) {
      Button(action: expand) {
        HStack(spacing: 9) {
          JamCover(artwork: track?.album?.artwork)
            .frame(width: cover, height: cover)
          VStack(alignment: .leading, spacing: 0) {
            if visible {
              JamMarquee(text: title, font: .subheadline.weight(.semibold), mini: true)
            } else {
              Text(title).font(.subheadline.weight(.semibold))
            }
            if let detail, !compact && (type <= .xLarge || client.confirmation != nil) {
              Text(detail).font(.caption).foregroundStyle(Color.jamMuted)
            }
          }
          .dynamicTypeSize(...DynamicTypeSize.accessibility1)
          .frame(maxWidth: .infinity, alignment: .leading)
          .modifier(JamSkipGesture())
          .clipped()
        }
        .lineLimit(1)
        .padding(.trailing, 4)
        .contentShape(Rectangle())
      }
      .accessibilityLabel([title, detail].compactMap { $0 }.joined(separator: ", "))
      .accessibilityHint("Show Now Playing")
      .simultaneousGesture(DragGesture(minimumDistance: 20).onEnded { gesture in
        if -gesture.translation.height > max(26, abs(gesture.translation.width)) { expand() }
      })
      if client.confirmation != nil, let undo = client.undoID {
        Button("Undo") { client.send(.undo(commandId: undo)) }
          .font(.subheadline.weight(.semibold)).frame(minWidth: 44, minHeight: 44)
      } else if !compact {
        Button(action: session) {
          Image(systemName: live.outputSymbol).font(.system(size: 14))
            .foregroundStyle(Color.jamAccent)
            .frame(width: 40, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Playback device: \(live.deviceName ?? "None")")
        if let track { JamHeart(item: .track(track), size: 18) }
      }
      JamPlayButton(live: live, size: compact ? 19 : 21, width: compact ? 40 : 44)
        .disabled(live.state.current == nil && !live.canPlayQueue)
    }
    .padding(.leading, compact ? 2 : 12)
    .padding(.trailing, compact ? 0 : 6)
    .buttonStyle(.plain)
    .foregroundStyle(Color.jamText)
  }
}

/// The cover shelf comes from the shared player, never the host's private
/// history. The same album only needs one tile, even for a whole release.
struct JamHome: View {
  let live: JamSnapshot
  let session: () -> Void
  let expand: (JamPlayerPage) -> Void
  let browse: (JamPage?) -> Void
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var trackStore: JamTrackStore
  @Environment(\.dynamicTypeSize) private var type

  private var upcoming: [QueueEntry] {
    guard let queue = live.queue else { return [] }
    return Array(live.visibleLists.flatMap { $0.entries(in: queue).prefix(6) }.prefix(6))
  }

  private var albums: [AlbumRef] {
    var seen = Set<String>()
    return ([live.state.current].compactMap { $0 } + upcoming)
      .compactMap { trackStore.summary($0)?.album }
      .filter { seen.insert($0.id).inserted }
  }

  var body: some View {
    let next = upcoming
    let shelf = albums
    GeometryReader { area in
      let columns = jamColumns(area.size.width, type)
      let side = max(1, floor((area.size.width - 44 - 12 * CGFloat(columns - 1)) / CGFloat(columns)))
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          HStack {
            Text("Home").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
            Spacer()
            Button(action: session) {
              Text(String((client.name ?? "Guest").prefix(1)).uppercased())
                .font(.headline).foregroundStyle(.white)
                .frame(width: 36, height: 36).background(Color.jamMuted, in: Circle())
                .frame(height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Listening with \(live.hostName). Edit name and session")
          }
          .padding(.top, 14).padding(.bottom, 25)
          if !shelf.isEmpty {
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: 12, alignment: .topLeading), count: columns),
                      alignment: .leading, spacing: 18) {
              ForEach(shelf) { album in
                Button { browse(.album(album.id)) } label: {
                  VStack(alignment: .leading, spacing: 6) {
                    JamCover(artwork: album.artwork, size: 300, radius: 9).frame(width: side, height: side)
                    Text(album.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                  }
                  .frame(width: side, alignment: .leading)
                  .contentShape(Rectangle())
                }
                .accessibilityHint("Go to Album")
              }
            }
            .padding(.bottom, 44)
          }
          if !next.isEmpty {
            HStack(alignment: .firstTextBaseline) {
              Text("Up Next").font(.title2.bold()).accessibilityAddTraits(.isHeader)
              Spacer()
              Button { expand(.queue) } label: {
                HStack(spacing: 5) {
                  Text("See All")
                  Image(systemName: "chevron.right").imageScale(.small)
                }
                .font(.subheadline).foregroundStyle(Color.jamMuted).frame(minHeight: 44)
              }
              .accessibilityLabel("Show queue")
            }
            .padding(.bottom, 3)
            ForEach(next) { entry in
              let track = trackStore.summary(entry)
              HStack(spacing: 0) {
                Button { client.send(.playQueueEntry(entryId: entry.id)) } label: {
                  HStack(spacing: 12) {
                    JamCover(artwork: track?.album?.artwork).frame(width: 42, height: 42)
                    VStack(alignment: .leading, spacing: 2) {
                      Text(track?.title ?? "Loading…").font(.body)
                      Text(track?.artistCredit ?? "").font(.subheadline).foregroundStyle(Color.jamMuted)
                    }
                    .lineLimit(type.isAccessibilitySize ? 2 : 1)
                    Spacer(minLength: 0)
                  }
                  .frame(minHeight: 56)
                  .contentShape(Rectangle())
                }
                .disabled(!entry.isPlayable || track?.playableInJam == false)
                if let track { JamHeart(item: .track(track)).foregroundStyle(Color.jamMuted) }
              }
              .task(id: client.summaryRequest(entry)) { client.request(entry) }
              if entry.id != next.last?.id { Divider().padding(.leading, 54) }
            }
          } else {
            RemoteEmpty(title: "Listening with \(live.hostName)", symbol: "music.note",
                        message: "Search for music to play on \(live.deviceName ?? "the host’s device").") {
              Button("Search Music") { browse(nil) }.buttonStyle(.borderedProminent)
            }
          }
        }
        .padding(.horizontal, 22).padding(.bottom, 24)
      }
      .foregroundStyle(Color.jamText)
      .buttonStyle(.plain)
    }
  }
}

func jamColumns(_ width: CGFloat, _ type: DynamicTypeSize) -> Int {
  if type.isAccessibilitySize { return 1 }
  if width < 360 || type >= .xxLarge { return 2 }
  return max(3, Int(width / 162))
}

struct JamSessionSheet: View {
  let close: (() -> Void)?
  @EnvironmentObject private var client: JamClient
  @Environment(\.dismiss) private var dismiss
  @State private var editingName = false
  @State private var text = ""
  @State private var leaving = false

  var body: some View {
    NavigationStack {
      List {
        if let live = client.live {
          Section {
            Label(live.deviceName ?? "No playback device", systemImage: live.outputSymbol)
            if let editing = live.allowLibraryEdits {
              LabeledContent {
                Text(editing ? "Can Edit" : "View Only")
              } label: {
                Label(client.hostLibrary, systemImage: "music.note.list")
              }
            }
            Button {
              let name = client.name ?? ""
              text = name.hasPrefix("Guest ") && Int(name.dropFirst(6)) != nil ? "" : name
              editingName = true
            } label: {
              HStack {
                Label("Edit Name", systemImage: "pencil")
                Spacer()
                Text(client.name ?? "Guest").foregroundStyle(.secondary)
              }
            }
          } footer: {
            Text("Music plays on the host’s device. This device stays silent.")
          }
          Section(plural(live.members.count, "Listener")) {
            ForEach(live.members, id: \.userId) { member in
              let host = member.userId == live.members.first?.userId
              Label {
                VStack(alignment: .leading) {
                  Text(member.name)
                  if host { Text("Host").font(.caption).foregroundStyle(.secondary) }
                  else if member.userId == client.participant { Text("You").font(.caption).foregroundStyle(.secondary) }
                }
              } icon: {
                Image(systemName: host ? "crown" : "person.crop.circle")
              }
            }
          }
          Section {
            Button(role: .destructive) { leaving = true } label: {
              Label("Leave Session", systemImage: "rectangle.portrait.and.arrow.right")
            }
          }
        }
      }
      .navigationTitle("Listening Together")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button { dismiss() } label: { Label("Close", systemImage: "xmark") }
        }
      }
    }
    .alert("Your Name", isPresented: $editingName) {
      TextField("Name (optional)", text: $text)
        .textContentType(.nickname).textInputAutocapitalization(.words)
      Button("Save") { Task { await client.rename(text) } }.disabled(text.utf16.count > 32)
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Everyone in this session sees your name. Leave it blank to appear as a guest.")
    }
    .confirmationDialog("Leave Listen Together?", isPresented: $leaving, titleVisibility: .visible) {
      Button("Leave Session", role: .destructive) {
        Task { await client.leave() }
        close?()
      }
      Button("Cancel", role: .cancel) {}
    }
  }
}
