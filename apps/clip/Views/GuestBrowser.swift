import SwiftUI

/// Both accessory layouts use the same artwork, title and swipe behaviour
/// as MiniPlayerContent. The guest never registers a playback device.
struct JamMiniPlayer: View {
  let live: JamSnapshot
  let motion: JamPlayerMotion
  let session: () -> Void
  @EnvironmentObject private var client: JamClient
  @Environment(\.tabViewBottomAccessoryPlacement) private var placement
  @State private var strip = JamStrip()

  var body: some View {
    let compact = placement == .inline
    MiniContent(live: live, compact: compact, strip: strip, motion: motion, session: session)
      // The player grows from exactly this frame, so fill the accessory. Match its cap in tabChrome.ts.
      .frame(maxWidth: 600, maxHeight: .infinity)
      // The finger can start over any control. A pan cancels the underlying button's tap.
      .contentShape(Rectangle())
      .gesture(JamPan.skip(.skipTitle, strip, client, enabled: !motion.active && client.connected))
      .gesture(JamPan.pullUp(motion))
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
    let status = client.confirmation ?? motion.status(live)
    let twoLines = !compact && (status != nil || (live.state.current != nil && type <= .xLarge))
    let target = JamSkipEntries(live).target
    let cover = Self.cover(compact)
    let titles = MiniTitles(live: live, strip: strip, still: stage != nil || motion.active, status: status, twoLines: twoLines)
      .dynamicTypeSize(...(compact || twoLines ? DynamicTypeSize.xLarge : .accessibility1))
      // The opener names the current song and exposes the two skip actions.
      // Titles staged beyond either edge must never become separate stops.
      .accessibilityHidden(true)
    HStack(spacing: 0) {
      HStack(spacing: 0) {
        JamCover(artwork: track?.album?.artwork)
          .frame(width: cover, height: cover)
          .opacity(stage != nil ? 0 : 1)
        if let stage {
          titles.posed(motion) { $0.offset(x: $1.bubbleTitle(stage)) }
        } else {
          titles
        }
      }
      .frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity)
      .contentShape(Rectangle())
      .onTapGesture { motion.open() }
      .accessibilityElement(children: .ignore)
      .accessibilityAddTraits(.isButton)
      .accessibilityLabel(["Open Now Playing", title, track?.artistCredit, client.spokenConfirmation ?? status]
        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
      .accessibilityAction { motion.open() }
      .accessibilityActions {
        if client.connected && target.canAdvance { Button("Next track") { client.skip(target) } }
        if client.connected && target.previous != nil { Button("Previous track") { client.skip(target, previous: true) } }
      }
      if !compact {
        Image(systemName: live.outputSymbol).font(.system(size: 19))
          .foregroundStyle(Color.jamAccent)
          .frame(width: 44, height: 44)
          .jamOutputButton(live, session: session, mini: true)
        if let track {
          JamHeart(item: .track(track), size: 19)
        } else if live.state.current != nil && live.allowLibraryEdits != nil {
          Color.clear.frame(width: 44, height: 44)
        }
      }
      JamPlayButton(live: live, size: compact ? 19 : 21, width: 44, busy: motion.loading(live))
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
              .modifier(JamStripPage(strip: strip, slot: page.slot, width: width, title: true))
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
  @Environment(\.openJamPage) private var open
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
  @State private var mixes: [LibraryItem] = []
  @State private var playlists: [LibraryItem] = []
  @State private var recent: [LibraryItem] = []
  @State private var loadedRevision: Int?
  @State private var shelfFailed = false
  @State private var shelfAttempt = 0
  private var source = JamListSource()

  private var upcoming: [QueueEntry] {
    guard let queue = live.queue else { return [] }
    return Array(live.visibleLists.flatMap { $0.entries(in: queue).prefix(5) }.prefix(5))
  }

  var body: some View {
    let next = upcoming
    JamTabPage { _, _ in
      titleRow(inline: true)
    } content: { width, row in
      let grid = JamBrowseLayout.recent(width: width, wrap: type >= .xxxLarge)
      let compact = JamHomeShelves.compactEntries(current: live.state.current, next: next, queue: live.queue,
                                                  limit: grid.recentLimit)
      let visible = next + compact.filter { !next.contains($0) }
      list(width: width, grid: grid, compact: compact, entries: next, row: row)
        .task(id: visible.map { client.summaryRequest($0) }) {
          for entry in visible { client.request(entry) }
        }
    }
    .task(id: client.connected ? [client.libraryRevision, shelfAttempt] : nil) {
      let revision = client.libraryRevision
      guard client.connected, live.allowLibraryEdits != nil, loadedRevision != revision else { return }
      // Keep the previous shelves if a refresh fails. A pop back from an
      // album with no Library change shouldn't start any new requests.
      shelfFailed = false
      do {
        try await client.waitForLibraryEdits(revision)
        if client.api.supportsLibraryFilters {
          let home = try await client.api.homeShelves()
          try Task.checkCancellation()
          mixes = home.mixes.map { .mix($0, playedAt: nil, pinned: false) }
          playlists = home.playlists.map { .playlist($0.summary, playedAt: nil, pinned: false) }
          recent = home.recent.map { .album($0, playedAt: nil, pinned: false) }
        } else {
          let page = try await client.api.library(.items, sort: .played, cursor: nil)
          try Task.checkCancellation()
          var seen = Set<String>()
          let unique = page.items.filter { seen.insert($0.id).inserted }
          mixes = Array(unique.filter { if case .mix = $0 { true } else { false } }.prefix(12))
          playlists = Array(unique.filter { if case .playlist = $0 { true } else { false } }.prefix(12))
        }
        loadedRevision = revision
      } catch {
        if !Task.isCancelled, client.libraryRevision == revision { shelfFailed = true }
      }
    }
  }

  private func list(width: CGFloat, grid: JamBrowseLayout, compact: [QueueEntry], entries: [QueueEntry],
                    row: JamTabRow?) -> some View {
    let rail = JamTileLayout.rail(JamBrowseLayout.rail(width: width, base: 146, accessibility: type.isAccessibilitySize))
    let shared = live.allowLibraryEdits != nil
    let shelf = JamHomeShelves.compactAlbums(compact.compactMap { trackStore.summary($0) },
                                            recent: shared && loadedRevision == client.libraryRevision ? recent : [])
    var list = JamListContent()
    var slots = ["header": AnyView(header(row))]
    list.addSection("header", slot: "header", kind: "tiles")
    if !shelf.isEmpty {
      list.addCollections(shelf, source: source, section: "recent", layout: .grid(grid, compact: true))
    }
    if client.connected, shared, loadedRevision == nil || shelfFailed {
      list.addSection("shelfStatus", slot: "shelfStatus")
      slots["shelfStatus"] = AnyView(JamPageFooter(loading: !shelfFailed, failed: shelfFailed) {
        shelfAttempt += 1
      })
    }
    if shared && !mixes.isEmpty {
      list.addTitle("Saved Mixes", section: "mixesTitle", top: 26)
      list.addCollections(mixes, source: source, section: "mixes", layout: rail)
    }
    if !entries.isEmpty {
      list.addTitle("Up Next", section: "nextTitle", top: 26, seeAll: { expand(.queue) })
      addUpNext(entries, width: width, into: &list, slots: &slots)
    } else if shelf.isEmpty && (!shared || (loadedRevision != nil && mixes.isEmpty && playlists.isEmpty && recent.isEmpty)) {
      list.addSection("empty", slot: "empty")
      slots["empty"] = AnyView(RemoteEmpty(title: "Listening with \(live.hostName)", symbol: "music.note",
                                           message: "Search for music to play on \(live.deviceName ?? "the host’s device").") {
        Button("Search Music") {
          UISelectionFeedbackGenerator().selectionChanged()
          browse(nil)
        }.buttonStyle(.glassProminent).controlSize(.large).tint(.jamAccent)
      })
    }
    if shared && !playlists.isEmpty {
      list.addTitle("Playlists", section: "playlistsTitle", top: 26)
      list.addCollections(playlists, source: source, section: "playlists", layout: rail)
    }
    if shared && live.supportsLibraryFilters == true && !recent.isEmpty {
      list.addTitle("Recently Added", section: "collectionTitle", top: 26, seeAll: {
        UISelectionFeedbackGenerator().selectionChanged()
        open(.collectionAlbums)
      })
      list.addCollections(recent, source: source, section: "collection", layout: rail)
    }
    return JamNativeList(content: list, slots: slots, tabRow: row, tabRoot: true, homeRequest: homeRequest)
  }

  private func addUpNext(_ entries: [QueueEntry], width: CGFloat, into list: inout JamListContent,
                         slots: inout [String: AnyView]) {
    let ranges = JamBrowseLayout.songColumns(width: width, count: entries.count, accessibility: type.isAccessibilitySize)
    if ranges.count <= 1 {
      configureUpNext(entries, offset: 0, inset: 8, insetTrailing: 8, separatorTrailing: 16, into: &list)
      return
    }
    let gap: CGFloat = 24
    let inset: CGFloat = 8
    let cellWidth = (width - inset * 2 - CGFloat(ranges.count - 1) * gap) / CGFloat(ranges.count)
    let category = UIContentSizeCategory(type)
    let scale = source.displayScale
    let columns = ranges.map { range -> AnyView in
      var column = JamListContent()
      column.bottomPadding = 0
      configureUpNext(Array(entries[range]), offset: range.lowerBound, inset: 0, insetTrailing: 0,
                      separatorTrailing: 16, into: &column)
      let height = column.visibleItems([:]).values.reduce(CGFloat.zero) {
        $0 + SongRowLayout($1.song, width: cellWidth, category: category, scale: scale).height
      }
      return AnyView(JamNativeList(content: column, fitsContent: true)
        .frame(width: cellWidth, height: ceil(height * scale) / scale))
    }
    let name = "next:columns"
    list.addSection("next", slot: name)
    slots[name] = AnyView(HStack(alignment: .top, spacing: gap) {
      ForEach(columns.indices, id: \.self) { columns[$0] }
    }.padding(.horizontal, inset))
  }

  private func configureUpNext(_ entries: [QueueEntry], offset: Int, inset: Double, insetTrailing: Double,
                               separatorTrailing: Double, into list: inout JamListContent) {
    let ids = entries.map(\.id)
    for (position, entry) in entries.enumerated() {
      list.items[entry.id] = upNextRow(entry, at: offset + position)
    }
    list.addSection("next", items: ids, kind: "song", inset: inset, insetTrailing: insetTrailing,
                    separatorTrailing: separatorTrailing)
    list.swipes["last"] = SwipeSpec(id: "last", title: "Add to queue", icon: "text.line.last.and.arrowtriangle.forward",
                                    tint: "#3D826D", destructive: nil)
    list.swipes["end"] = SwipeSpec(id: "end", title: "Move to end", icon: "text.line.last.and.arrowtriangle.forward",
                                   tint: "#3D826D", destructive: nil)
    list.swipes["next"] = SwipeSpec(id: "next", title: "Play next", icon: "text.line.first.and.arrowtriangle.forward",
                                    tint: "#8071D4", destructive: nil)
    list.fullSwipe = ["leading"]
    list.menu = { item, _ in upNextMenu(item) }
    list.action = { type, item, id in performUpNext(type, item, id) }
  }

  private func upNextRow(_ entry: QueueEntry, at index: Int) -> ItemContent {
    let song = trackStore.summary(entry)
    let upcoming = live.upcoming(entry.id)
    let hydrated = song != nil
    let playable = hydrated && entry.isPlayable && song?.playableInJam == true
    let title = song?.title ?? (client.connected ? "Loading…" : "Song not loaded")
    let detail: String? = if let song {
      song.artistCredit.isEmpty ? nil : song.artistCredit
    } else {
      client.connected ? nil : "Needs a connection"
    }
    let editLabel = song.map { "\($0.title) by \($0.artistCredit)" } ?? "queued song \(index + 1)"
    var label: String
    if let song {
      label = (playable ? "Play " : "") + editLabel
      if song.explicit == true { label += ", Explicit" }
      if !playable { label += ", Unavailable" }
    } else {
      label = client.connected ? "Loading queued song \(index + 1)" : "Song not loaded, Needs a connection"
    }
    let leading: [String]? = hydrated && playable && upcoming?.canAppend != false
      ? [upcoming?.list == .manual ? "end" : "last"] : nil
    let trailing: [String] = hydrated && playable && upcoming?.canPromote != false ? ["next"] : []
    return ItemContent(kind: "song", menu: hydrated, song: SongContent(
      title: title, explicit: song?.explicit, detail: detail, mark: nil, number: nil,
      cover: song.flatMap { client.artworkAPI.cover($0.album?.artwork, size: JamBrowseLayout.artworkSize(42, scale: source.displayScale)) },
      state: nil, unavailable: !playable, heart: song.flatMap { source.heart(.track($0)) },
      continueLabel: nil, label: label, editLabel: editLabel,
      menuLabel: "More options for \(song?.title ?? editLabel)",
      leading: leading, trailing: trailing, separator: nil))
  }

  private func upNextMenu(_ entryID: String) -> [MenuEntry] {
    let snapshot = client.live ?? live
    guard let upcoming = snapshot.upcoming(entryID), let song = trackStore.summary(upcoming.entry) else { return [] }
    let isCurrent = snapshot.state.current?.trackId == song.id
    var play = upcoming.canPlay(song) ? MenuEntry.queued(upcoming) : []
    if isCurrent {
      play.removeAll { $0.id == "play" || $0.id == "next" }
      if !snapshot.state.playing && upcoming.canPlay(song) {
        play.insert(.action("resume", "Play", "play.fill"), at: 0)
      }
    }
    var library = [MenuEntry]()
    if client.canEditLibrary {
      library.append(source.saveEntry(.track(song)))
      if song.playableInJam { library.append(.playlist) }
    }
    var links = [MenuEntry]()
    if client.canSuggest && song.canSeedSimilar { links.append(.similar) }
    if song.album != nil { links.append(.action("album", "Go to Album", "square.stack")) }
    links += MenuEntry.artists(song.artists)
    if !song.credits.isEmpty { links.append(.action("credits", "Credits", "person.2")) }
    if isCurrent { links.append(.action("info", "Track Info", "info.circle")) }
    let edit: [MenuEntry] = [.action("remove", "Remove from Queue", "trash", destructive: true)]
    return MenuEntry.sections(play: play, library: library, links: links, edit: edit)
  }

  private func performUpNext(_ type: String, _ entryID: String, _ id: String?) {
    guard let current = client.live, let row = current.upcoming(entryID),
          let song = trackStore.summary(row.entry) else { return }
    let action = id ?? type
    switch action {
    case "play":
      guard client.connected, row.canPlay(song) else { return }
      UISelectionFeedbackGenerator().selectionChanged()
      client.playQueued(entryID)
    case "resume":
      if let currentEntry = current.currentEntry(for: song.id) {
        client.playCurrent(currentEntry, restart: false)
      }
    case "next":
      guard client.connected, row.canPlay(song), row.canPromote else { return }
      UISelectionFeedbackGenerator().selectionChanged()
      client.queue(entryID, placement: .next)
    case "end":
      guard client.connected, row.list == .manual, row.canPlay(song), row.canAppend else { return }
      UISelectionFeedbackGenerator().selectionChanged()
      client.move(row.entry, to: .manual, index: row.count - 1)
    case "last":
      guard row.canPlay(song), row.canAppend else { return }
      if row.list == .manual {
        guard client.connected else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        client.move(row.entry, to: .manual, index: row.count - 1)
      } else {
        let entry = row.entry
        let seed = QueueSeed(trackId: entry.trackId, albumId: entry.albumId, durationMs: entry.durationMs, state: entry.state)
        client.enqueueWithFeedback([seed], placement: .last, songs: [song])
      }
    case "remove":
      guard client.connected else { return }
      UISelectionFeedbackGenerator().selectionChanged()
      client.send(.removeFromQueue(entryId: entryID))
    case "heart", "like", "unlike":
      source.save(.track(song), action: action)
    case "playlist":
      if client.canEditLibrary, song.playableInJam { client.playlistPicker = JamPlaylistPicker(tracks: [song]) }
    case "similar":
      if client.canSuggest && song.canSeedSimilar { open(.similar(.track(song.id))) }
    case "album":
      if let album = song.album { open(.album(album.id)) }
    case "credits":
      if !song.credits.isEmpty { client.trackSheet = .credits(song) }
    case "info":
      if current.state.current?.trackId == song.id { client.trackSheet = .info }
    default:
      if let artist = song.artists.first(where: { action == "artist:\($0.id)" }) { open(.artist(artist.id)) }
    }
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
      Button {
        UISelectionFeedbackGenerator().selectionChanged()
        session()
      } label: {
        Text(String((client.name ?? "Guest").prefix(1)).uppercased())
          .font(.system(size: 17, weight: .semibold)).foregroundStyle(.white)
          .frame(width: 36, height: 36).background(Color.jamMuted, in: Circle())
          .frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .buttonStyle(AccountPress())
      .accessibilityLabel("Listening with \(live.hostName). Edit name and session")
      .padding(.trailing, -4)
    }
  }

  private struct AccountPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
      configuration.label.opacity(configuration.isPressed ? 0.6 : 1)
    }
  }
}

struct JamSessionSheet: View {
  let close: (() -> Void)?
  @EnvironmentObject private var client: JamClient
  @Environment(\.dismiss) private var dismiss
  @State private var editingName = false
  @State private var savingName = false
  @State private var nameError: String?
  @State private var text = ""
  @State private var leaving = false

  var body: some View {
    NavigationStack {
      List {
        if let live = client.live {
          Section {
            Label {
              VStack(alignment: .leading, spacing: 2) {
                Text(live.deviceName ?? "No playback device")
                if live.deviceName != nil {
                  Text(live.state.current == nil ? "Not Playing" : live.state.playing ? "Playing" : "Paused")
                    .font(.subheadline).foregroundStyle(.secondary)
                }
              }
            } icon: { Image(systemName: live.outputSymbol) }
            if let editing = live.allowLibraryEdits {
              LabeledContent {
                Text(editing ? "Can Edit" : "View Only")
              } label: {
                Label(client.hostLibrary, systemImage: "music.note.list")
              }
            }
            Button {
              if nameError == nil {
                let name = client.name ?? ""
                text = name.hasPrefix("Guest ") && Int(name.dropFirst(6)) != nil ? "" : name
              }
              editingName = true
            } label: {
              HStack {
                Label("Edit Name", systemImage: "pencil")
                Spacer()
                if savingName { ProgressView() } else { Text(client.name ?? "Guest").foregroundStyle(.secondary) }
              }
            }
            .disabled(!client.connected || savingName)
          } footer: {
            if client.disconnected {
              Text("Reconnecting…")
            } else if let nameError {
              Text(nameError).foregroundStyle(.red)
            } else {
              Text("Music plays on the host’s device. This device stays silent.")
            }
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
            if let close {
              Button {
                close()
              } label: {
                Label("Close", systemImage: "xmark.circle")
              }
            }
            Button(role: .destructive) { leaving = true } label: {
              Label("Leave Session", systemImage: "rectangle.portrait.and.arrow.right")
            }
            .confirmationDialog("Leave Listen Together?", isPresented: $leaving, titleVisibility: .visible) {
              Button("Leave Session", role: .destructive) {
                Task { await client.leave() }
                close?()
              }
              Button("Cancel", role: .cancel) {}
            }
          } footer: {
            if close != nil {
              Text("Close returns to Squirmy without leaving this session.")
            }
          }
        }
      }
      .listSectionSpacing(.compact)
      .navigationTitle("Listening Together")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) { Button(role: .close) { dismiss() } }
      }
    }
    .alert("Your Name", isPresented: $editingName) {
      TextField("Name (optional)", text: $text)
        .textContentType(.nickname).textInputAutocapitalization(.words)
      Button("Save") {
        let cleaned = Self.sanitizeName(text)
        guard cleaned.utf16.count <= 32 else {
          nameError = "Use 32 characters or fewer."
          return
        }
        text = cleaned
        nameError = nil
        savingName = true
        Task {
          nameError = await client.rename(cleaned)
          savingName = false
        }
      }
      .disabled(!client.connected || Self.sanitizeName(text).utf16.count > 32)
      Button("Cancel", role: .cancel) { nameError = nil }
    } message: {
      Text("Everyone in this session sees your name. Leave it blank to appear as a guest.")
    }
  }

  /// Strip Unicode control characters (Cc) and bidirectional overrides/isolates
  /// before sending so the server's name check never rejects pasted text.
  private static func sanitizeName(_ raw: String) -> String {
    let scalars = raw.unicodeScalars.filter { scalar in
      scalar.properties.generalCategory != .control
        && !(0x202A...0x202E).contains(scalar.value)
        && !(0x2066...0x2069).contains(scalar.value)
    }
    return String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
  }
}
