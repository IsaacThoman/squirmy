import SwiftUI

/// Both accessory layouts use the same artwork, title and swipe behaviour
/// as MiniPlayerContent. The guest never registers a playback device.
struct JamMiniPlayer: View {
  let live: JamSnapshot
  let motion: JamPlayerMotion
  let session: () -> Void
  @Environment(\.tabViewBottomAccessoryPlacement) private var placement
  @State private var strip = JamStrip()

  var body: some View {
    let compact = placement == .inline
    MiniContent(live: live, compact: compact, strip: strip, motion: motion, session: session)
      // The player grows from exactly this frame, so fill the accessory. Match its cap in tabChrome.ts.
      .frame(maxWidth: 600, maxHeight: .infinity)
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
        guard !frame.isEmpty else { return }
        motion.accessory = JamBubble(frame: frame, coverSize: MiniContent.cover(compact), coverInset: MiniContent.inset(compact),
                                     compact: compact)
      }
      // The growing player draws the same thing over this one. Keep taking the finger that pulls it up.
      .opacity(motion.active && !motion.reduceMotion ? 0.02 : 1)
      .accessibilityHidden(motion.expanded)
  }
}

struct MiniContent: View {
  let live: JamSnapshot
  let compact: Bool
  let strip: JamStrip
  let motion: JamPlayerMotion
  /// Set for the still copy that the player grows out of. The player itself draws the cover then.
  var stage: JamPlayerStage?
  let session: () -> Void
  @EnvironmentObject private var client: JamClient
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  static func cover(_ compact: Bool) -> CGFloat { compact ? 28 : 36 }
  static func inset(_ compact: Bool) -> CGFloat { compact ? 10 : 12 }

  var body: some View {
    let track = client.currentSummary
    let title = track?.title ?? (live.state.current == nil ? "Not Playing" : "")
    let status = client.confirmation ?? live.playbackStatus
    let twoLines = !compact && (status != nil || (live.state.current != nil && type <= .xLarge))
    let target = JamSkipEntries(live).target
    let cover = Self.cover(compact)
    let titles = MiniTitles(live: live, strip: strip, still: stage != nil || motion.active, status: status, twoLines: twoLines)
      .dynamicTypeSize(...(compact || twoLines ? DynamicTypeSize.xLarge : .accessibility1))
    HStack(spacing: 0) {
      HStack(spacing: 0) {
        JamCover(artwork: track?.album?.artwork)
          .frame(width: cover, height: cover)
          .opacity(stage != nil && live.state.current != nil ? 0 : 1)
        if let stage {
          titles.posed(motion) { $0.offset(x: $1.bubbleTitle(stage)) }
        } else {
          titles
        }
      }
      .frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity)
      .contentShape(Rectangle())
      .onTapGesture { motion.open() }
      .gesture(JamPan.skip(.skipTitle, strip, client, enabled: !motion.active))
      .gesture(JamPan.pullUp(motion))
      .accessibilityElement(children: .ignore)
      .accessibilityAddTraits(.isButton)
      .accessibilityLabel(["Open Now Playing", title, track?.artistCredit, status]
        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
      .accessibilityAction { motion.open() }
      .accessibilityActions {
        if target.canAdvance { Button("Next track") { client.skip(target) } }
        if target.previous != nil { Button("Previous track") { client.skip(target, previous: true) } }
      }
      if client.confirmation != nil, let undo = client.undoID {
        Button("Undo") { client.send(.undo(commandId: undo)) }
          .font(.subheadline.weight(.semibold)).frame(minWidth: 44, minHeight: 44)
      } else if !compact {
        Button(action: session) {
          Image(systemName: live.outputSymbol).font(.system(size: 19))
            .foregroundStyle(Color.jamAccent)
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Playback device: \(live.deviceName ?? "None")")
        if let track { JamHeart(item: .track(track), size: 19) }
      }
      JamPlayButton(live: live, size: compact ? 19 : 21, width: 44)
        .disabled(live.state.current == nil && !live.canPlayQueue)
    }
    .padding(.leading, Self.inset(compact))
    .padding(.trailing, 4)
    .buttonStyle(.plain)
    .foregroundStyle(Color.jamText)
    .onChange(of: live.state.current?.id) { strip.songChanged() }
    .onChange(of: reduceMotion, initial: true) { strip.reduceMotion = reduceMotion }
  }
}

/// The title and artist, with the songs either side out of sight until a swipe brings one in. As
/// SwipeTitles.tsx, an artist they all share or a playback status stays put while the titles slide.
private struct MiniTitles: View {
  let live: JamSnapshot
  let strip: JamStrip
  let still: Bool
  let status: String?
  let twoLines: Bool
  @EnvironmentObject private var tracks: JamTrackStore
  @State private var width: CGFloat = 0

  var body: some View {
    let entries = JamSkipEntries(live)
    let pages = entries.pages(live.state.current)
    let songs = pages.map { tracks.summary($0.entry) }
    let current = tracks.summary(live.state.current)
    let credit = status ?? current?.artistCredit
    let fixed = twoLines && (status != nil || songs.allSatisfy { $0?.artistCredit == current?.artistCredit })
    lines("", credit, showsCredit: fixed)
      .overlay {
        if live.state.current == nil {
          lines("Not Playing", credit, showsCredit: !fixed)
        } else {
          ForEach(Array(zip(pages, songs)), id: \.0.id) { page, song in
            lines(song?.title, page.slot == 0 ? credit : song?.artistCredit, showsCredit: !fixed,
                             scrolls: page.slot == 0 && !still)
              .frame(width: width > 0 ? width : nil)
              .modifier(JamStripPage(strip: strip, slot: page.slot, width: width))
          }
        }
      }
      .frame(maxHeight: .infinity)
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: {
        width = $0
        strip.width = $0
      }
      .clipped()
      .lineLimit(1)
  }

  private func lines(_ title: String?, _ credit: String?, showsCredit: Bool, scrolls: Bool = false) -> some View {
    VStack(alignment: .leading, spacing: 1) {
      let text = title.flatMap { $0.isEmpty ? nil : $0 } ?? " "
      let font = Font.subheadline.weight(.semibold)
      if scrolls {
        JamMarquee(text: text, font: font, mini: true)
      } else {
        Text(text).font(font).frame(maxWidth: .infinity, alignment: .leading)
      }
      if twoLines {
        Text(credit ?? " ").font(.caption)
          .frame(maxWidth: .infinity, alignment: .leading)
          .opacity(showsCredit ? 1 : 0)
      }
    }
    .padding(.leading, 7)
  }
}

/// The first shelf comes from the shared player. The guest does not have
/// access to the listener's history or personal recommendations.
struct JamHome: View {
  let live: JamSnapshot
  let session: () -> Void
  let expand: (JamPlayerPage) -> Void
  let browse: (JamPage?) -> Void
  let homeRequest: Int
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var trackStore: JamTrackStore
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  @State private var mixes: [LibraryItem] = []
  @State private var playlists: [LibraryItem] = []
  private var source = JamListSource()

  private var upcoming: [QueueEntry] {
    guard let queue = live.queue else { return [] }
    return Array(live.visibleLists.flatMap { $0.entries(in: queue).prefix(6) }.prefix(6))
  }

  private var albums: [LibraryItem] {
    var seen = Set<String>()
    return ([live.state.current].compactMap { $0 } + upcoming).compactMap { entry in
      guard let song = trackStore.summary(entry), let ref = song.album, seen.insert(ref.id).inserted else { return nil }
      let album = AlbumSummary(id: ref.id, title: ref.title, artistCredit: song.artistCredit,
                               artists: song.artists, artwork: ref.artwork)
      return .album(album, playedAt: nil, pinned: false)
    }
  }

  var body: some View {
    let next = upcoming
    JamTabPage { _, _ in
      titleRow(inline: true)
    } content: { width, row in
      list(width: width, entries: next, row: row)
    }
    .task(id: next.map { client.summaryRequest($0) }) {
      for entry in next { client.request(entry) }
    }
    .task(id: client.connected ? client.libraryRevision : nil) {
      guard client.connected, live.allowLibraryEdits != nil else { return }
      // One page of already-shared cards, with no detail fetch per album.
      // A failed refresh preserves the current shelves and live queue.
      guard let page = try? await client.api.library(.items, sort: .played, cursor: nil), !Task.isCancelled else { return }
      var seen = Set<String>()
      let unique = page.items.filter { seen.insert($0.id).inserted }
      mixes = Array(unique.filter { if case .mix = $0 { true } else { false } }.prefix(12))
      playlists = Array(unique.filter { if case .playlist = $0 { true } else { false } }.prefix(12))
    }
  }

  private func list(width: CGFloat, entries: [QueueEntry], row: JamTabRow?) -> some View {
    let grid = JamBrowseLayout.recent(width: width, wrap: type >= .xxxLarge)
    let rail = JamTileLayout.rail(JamBrowseLayout.rail(width: width, base: 146, accessibility: type.isAccessibilitySize))
    let shelf = Array(albums.prefix(grid.recentLimit))
    var list = JamListContent()
    var slots = ["header": AnyView(header(row))]
    list.addSection("header", slot: "header", kind: "tiles")
    if !shelf.isEmpty {
      list.addCollections(shelf, source: source, section: "recent", layout: .grid(grid, compact: true))
    }
    if live.allowLibraryEdits != nil && !mixes.isEmpty {
      list.addTitle("Saved Mixes", section: "mixesTitle", top: shelf.isEmpty ? 0 : 26)
      list.addCollections(mixes, source: source, section: "mixes", layout: rail, subtitle: { item in
        if case .mix(let mix, _, _) = item, !mix.description.isEmpty { return mix.description }
        return item.jamByline
      })
    }
    if !entries.isEmpty {
      list.addTitle("Up Next", section: "nextTitle", top: shelf.isEmpty && mixes.isEmpty ? 0 : 26, seeAll: { expand(.queue) })
      let selection = JamSelection(tracks: entries.map(trackStore.preview), context: .init(type: .other, title: "Up Next"))
      list.addShortSongs(selection, source: source, width: width, slots: &slots, section: "next",
                         entryIDs: entries.map(\.id), separatorTrailing: 16)
    } else {
      list.addSection("empty", slot: "empty")
      slots["empty"] = AnyView(RemoteEmpty(title: "Listening with \(live.hostName)", symbol: "music.note",
                                           message: "Search for music to play on \(live.deviceName ?? "the host’s device").") {
        Button("Search Music") { browse(nil) }.buttonStyle(.borderedProminent)
      })
    }
    if live.allowLibraryEdits != nil && !playlists.isEmpty {
      list.addTitle("Playlists", section: "playlistsTitle", top: 26)
      list.addCollections(playlists, source: source, section: "playlists", layout: rail)
    }
    return JamNativeList(content: list, slots: slots, tabRow: row, homeRequest: homeRequest)
  }

  @ViewBuilder private func header(_ row: JamTabRow?) -> some View {
    if let row {
      Color.clear.frame(height: row.contentTop)
    } else {
      titleRow(inline: false)
        .frame(minHeight: 48)
        .padding(.horizontal, 22).padding(.top, 12).padding(.bottom, 19)
    }
  }

  private func titleRow(inline: Bool) -> some View {
    HStack {
      Text("Home")
        .font(.system(size: inline ? 34 : 34 * min(scale, 1.3), weight: .bold))
        .foregroundStyle(Color.jamText)
        .accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
      Button(action: session) {
        Text(String((client.name ?? "Guest").prefix(1)).uppercased())
          .font(.system(size: 17, weight: .semibold)).foregroundStyle(.white)
          .frame(width: 36, height: 36).background(Color.jamMuted, in: Circle())
          .frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Listening with \(live.hostName). Edit name and session")
      .padding(.trailing, -4)
    }
  }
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
