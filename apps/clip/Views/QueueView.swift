import SwiftUI

/// The current song scrolls with the queue, below the songs played since Listen Together started.
/// What the host played before that is private.
struct JamQueue: View {
  let live: JamSnapshot
  let paneWidth: CGFloat
  let motion: JamPlayerMotion
  let selected: Bool
  let windows: JamQueueWindow.Cache
  let browse: (JamPage?) -> Void
  let session: () -> Void
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var trackStore: JamTrackStore
  private var source = JamListSource()

  @State private var homeRequest = 0
  @State private var orderRequest = 0
  @State private var menuSong: TrackSummary?

  private let now = "now"
  private typealias Behind = JamQueueWindow.Behind

  private var player: JamPlayerMenu {
    JamPlayerMenu(source: source, live: live, browse: browse, session: session)
  }

  var body: some View {
    // Stay live while opening, closing, or being dragged in either direction.
    let visible = selected && motion.active
    let window = visible ? windows.window(live) : nil
    JamNativeList(content: window.map(content) ?? JamListContent(), pinned: true, suspended: !visible,
       textStep: paneWidth == 0 ? 0 : paneWidth >= 400 ? 2 : 1,
       headerMode: "soft", homeRequest: homeRequest, resetRequest: orderRequest, nowPlayingRowShown: paneWidth > 0 || motion.onQueue,
       onShift: paneWidth > 0 ? nil : { motion.readShift = $0 }, onMove: move, onRange: { ranges in
         window?.forEach(near: ranges, ahead: 25) { section, indices in
           for index in indices { client.request(section.entries[index]) }
         }
       },
       onRest: { if paneWidth == 0 { motion.rested(at: $0) } })
      // Opened again, the list is back on the current song.
      .onChange(of: selected) { if selected { homeRequest += 1 } }
      .mask {
        VStack(spacing: 0) {
          Color.white
          LinearGradient(colors: [.white, .clear], startPoint: .top, endPoint: .bottom).frame(height: 28)
        }
      }
  }

  private func content(_ window: JamQueueWindow) -> JamListContent {
    var content = JamListContent()
    let state = live.state
    content.home = paneWidth > 0 ? "toggles" : now
    content.bottomPadding = 8
    for section in window.sections {
      guard let list = Behind(rawValue: section.id) else { continue }
      let header = "heading:\(list.rawValue)"
      let title = list == .history ? "History" : live.state.context?.title.map { "Previous from: \($0)" } ?? "Previous"
      content.items[header] = ItemContent(kind: "heading", title: title)
      content.addSection(list.rawValue, items: section.items, header: header, kind: "queue",
                         headerKind: "heading", inset: 24, clip: true, pin: PinSpec(below: nil, limit: "section", fades: nil))
      content.snapsToHome = true
    }
    if paneWidth == 0 {
      content.items[now] = nowPlaying
      content.addSection("now", items: [now], kind: "nowPlaying", inset: 0)
    }
    content.items["toggles"] = ItemContent(kind: "toggles", toggles: [
      ToggleSpec(id: "shuffle", symbol: "shuffle", label: "Shuffle", active: state.shuffle),
      ToggleSpec(id: "repeat", symbol: state.repeat == .one ? "repeat.1" : "repeat",
                 label: "Repeat \(state.repeat.rawValue)", active: state.repeat != .off),
      ToggleSpec(id: "autoplay", symbol: "infinity", label: "Autoplay", active: state.autoplay)
    ])
    content.addSection("controls", header: "toggles", kind: "queue", headerKind: "toggles",
                       inset: 24, pin: PinSpec(below: nil, limit: "none", fades: nil))
    let reorder = client.connected && live.visibleCount > 1
    for list in UpcomingList.allCases {
      let items = window.sections.first(where: { $0.id == list.rawValue })?.items ?? []
      let suggestions = list == .autoplayQueue
      guard suggestions || !items.isEmpty else { continue }
      let header = "heading:\(list.rawValue)"
      content.items[header] = heading(list, count: items.count)
      let pin = PinSpec(below: "toggles", limit: suggestions ? "none" : "section", fades: !suggestions)
      content.addSection(list.rawValue, items: items, header: header, kind: "queue", headerKind: "heading",
                         inset: 24, reorder: reorder && !items.isEmpty, moveGroup: "upcoming", clip: true, pin: pin)
    }
    for id in ["last", "end"] {
      content.swipes[id] = SwipeSpec(id: id, title: id == "last" ? "Add to queue" : "Move to end",
                                     icon: "text.line.last.and.arrowtriangle.forward", tint: "#3D826D", destructive: nil)
    }
    content.swipes["remove"] = SwipeSpec(id: "remove", title: "Remove from queue", icon: "trash", tint: nil, destructive: true)
    content.fullSwipe = ["leading", "trailing"]
    content.windowedItems = { rows($0, in: window) }
    content.menu = menu
    content.action = perform
    return content
  }

  private var nowPlaying: ItemContent {
    let song = client.currentSummary
    let title = song?.title ?? (live.state.current == nil ? "Not Playing" : "")
    let status = client.confirmation ?? motion.status(live)
    let detail = song?.artistCredit ?? ""
    return ItemContent(kind: "nowPlaying", title: title, detail: detail,
                       cover: client.artworkAPI.cover(song?.album?.artwork, size: 600),
                       label: [title, client.spokenConfirmation ?? status ?? detail].filter { !$0.isEmpty }.joined(separator: ", "),
                       menu: live.state.current != nil, menuLabel: "Song options", status: status, statusAction: client.confirmationAction,
                       heart: song.flatMap { source.heart(.track($0)) }, links: song?.album != nil || song?.artists.isEmpty == false,
                       linksHint: "Shows the album and artist")
  }

  private func heading(_ list: UpcomingList, count: Int) -> ItemContent {
    switch list {
    case .manual:
      ItemContent(kind: "heading", title: live.heading(list), detail: plural(count, "song"),
                  action: HeaderActionSpec(id: "clear", label: "Clear", spoken: "Clear queue"))
    case .queue:
      ItemContent(kind: "heading", title: live.heading(list),
                  detail: plural(count, "song"))
    case .autoplayQueue:
      ItemContent(kind: "heading", title: live.heading(list),
                  detail: live.state.autoplay ? "Similar music will keep playing" : "Turn on Autoplay to keep listening",
                  symbol: "infinity", symbolTone: live.state.autoplay ? nil : "quiet")
    }
  }

  private func rows(_ ranges: [String: [Int]], in window: JamQueueWindow) -> [String: ItemContent] {
    var result = [String: ItemContent]()
    let labels = jamQueueLabels(live.members, excluding: client.participant)
    let lists = window.sections.compactMap { UpcomingList(rawValue: $0.id) }
    window.forEach(near: ranges, ahead: 75) { section, indices in
      let items = section.entries
      let list = UpcomingList(rawValue: section.id)
      for index in indices {
        let entry = items[index]
        let added = entry.addedBy.flatMap { labels[$0] }
        guard let list else {
          result[section.items[index]] = row(entry, added: added, upcoming: nil, actions: [])
          continue
        }
        var actions: [AccessibilityActionSpec] = []
        if index > 0 || list != lists.first { actions.append(.init(id: "up", title: "Move up")) }
        if index < items.count - 1 || list != lists.last { actions.append(.init(id: "down", title: "Move down")) }
        actions.append(.init(id: "remove", title: "Remove from queue"))
        let upcoming = JamUpcomingEntry(entry: entry, list: list, index: index, count: items.count)
        result[section.items[index]] = row(entry, added: added, upcoming: upcoming, actions: actions)
      }
    }
    return result
  }

  private func row(_ entry: QueueEntry, added: String?, upcoming: JamUpcomingEntry?,
                   actions: [AccessibilityActionSpec]) -> ItemContent {
    let song = trackStore.summary(entry)
    let canPlay = entry.isPlayable && song?.playableInJam != false
    let hasActions = song != nil || !actions.isEmpty
    let title = song?.title ?? (client.connected ? "Loading…" : "Song not loaded")
    let credit: String?
    if song == nil && !client.connected { credit = "Needs a connection" }
    else if entry.blocked == true || song?.blocked == true { credit = "Song blocked" }
    else { credit = canPlay ? song?.artistCredit : "Not available" }
    let detail = [credit, added].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    let leading: String?
    if let upcoming { leading = upcoming.leadingSwipe(song) }
    else { leading = canPlay && song != nil ? "last" : nil }
    return ItemContent(
      kind: "queue", title: title, detail: detail, titleTone: song == nil ? "pending" : canPlay ? nil : "faded",
      detailTone: canPlay ? nil : "faded", faded: !canPlay,
      cover: client.artworkAPI.cover(song?.album?.artwork, size: JamBrowseLayout.artworkSize(48, scale: source.displayScale)),
      label: [title, detail].filter { !$0.isEmpty }.joined(separator: ", "),
      menu: hasActions, menuLabel: "More options for \(song?.title ?? "this song")", actions: actions,
      leading: leading.map { [$0] } ?? [], trailing: upcoming == nil ? [] : ["remove"],
      heart: song.flatMap { source.heart(.track($0), title: title) })
  }

  private func menu(_ item: String, _ name: String) -> [MenuEntry] {
    if item == now {
      // Like QueuePage.ios, the native list answers once at presentation.
      // The "now" row keeps its ID across skips, but its menu names this song.
      menuSong = client.currentSummary
      return name == "links" ? player.queueLinks : player.options
    }
    if let row = Behind.entry(item, in: live) {
      let song = trackStore.summary(row.entry)
      let play: [MenuEntry] = song?.playableInJam == true && row.entry.isPlayable
        ? [.action("play", "Play", "play.fill"), .next, .last] : []
      return songMenu(song, play: play)
    }
    guard let row = live.displayedUpcoming(item) else { return [] }
    let list = row.list
    let song = trackStore.summary(row.entry)
    let play = song != nil && row.canPlay(song) ? MenuEntry.queued(row) : []
    var edit = [MenuEntry]()
    if JamQueueDestination.step(entryID: row.entry.id, from: list, down: false, in: live) != nil {
      edit.append(.action("up", "Move Up", "chevron.up"))
    }
    if JamQueueDestination.step(entryID: row.entry.id, from: list, down: true, in: live) != nil {
      edit.append(.action("down", "Move Down", "chevron.down"))
    }
    // An unavailable song has no Play Next, and an empty manual queue has no drop target.
    if list != .manual && !row.canPlay(song) && live.queue?.manual.isEmpty == true {
      edit.append(.action("manual", "Move to Next in queue", "text.insert"))
    }
    edit.append(.action("remove", "Remove from Queue", "trash", destructive: true))
    return songMenu(song, play: play, edit: edit)
  }

  private func songMenu(_ song: TrackSummary?, play: [MenuEntry], edit: [MenuEntry] = []) -> [MenuEntry] {
    var choices = play, links = player.links(song)
    // The phone's trackActions offers Resume for another copy of the current
    // song. Tapping its row still selects that particular queue entry.
    if let song, live.state.current?.trackId == song.id {
      choices.removeAll { $0.id == "play" || $0.id == "next" }
      if !live.state.playing && !play.isEmpty { choices.insert(.action("resume", "Play", "play.fill"), at: 0) }
      links.append(.action("info", "Track Info", "info.circle"))
    }
    return MenuEntry.sections(play: choices, library: player.library(song), links: links, edit: edit, compactLibrary: false)
  }

  private func songAction(_ action: String, _ song: TrackSummary) {
    switch action {
    case "resume":
      if let entry = client.live?.currentEntry(for: song.id) { client.playCurrent(entry, restart: false) }
    case "info":
      if client.live?.state.current?.trackId == song.id { client.trackSheet = .info }
    default: player.songAction(action, song)
    }
  }

  private func perform(_ type: String, _ item: String, _ id: String?) {
    let action = id ?? type
    if item == now {
      if type == "select" {
        player.perform(action, song: menuSong)
        menuSong = nil
      } else {
        player.perform(action)
      }
      return
    }
    if type == "toggle" {
      UISelectionFeedbackGenerator().selectionChanged()
      guard let state = client.live?.state else { return }
      switch id {
      case "shuffle": client.send(.setShuffle(!state.shuffle, seed: randomSeed()))
      case "repeat": client.send(.setRepeat(state.repeat == .off ? .all : state.repeat == .all ? .one : .off))
      case "autoplay": client.send(.setAutoplay(!state.autoplay))
      default: break
      }
      return
    }
    if type == "header", item == "heading:manual", id == "clear" { client.send(.clearQueue); return }
    if let row = Behind.entry(item, in: client.live) { performBehind(type, action, row.list, row.entry); return }
    guard let current = client.live, let row = current.displayedUpcoming(item) else { return }
    let entry = row.entry, list = row.list
    let song = trackStore.summary(entry)
    if type == "swipe", action != "remove" {
      guard client.connected, action == row.leadingSwipe(song) else { return }
      if action == "end" || client.canEnqueue(1) { UISelectionFeedbackGenerator().selectionChanged() }
    }
    switch action {
    case "play": if song != nil { client.playQueued(entry.id) }
    case "remove": client.send(.removeFromQueue(entryId: entry.id))
    case "end" where list == .manual && row.canAppend:
      // The swipe reorders even an unavailable entry without playing it.
      client.move(entry, to: .manual, index: row.count - 1)
    case "last", "next":
      client.queue(entry.id, placement: action == "next" ? .next : .last)
    case "manual" where current.queue?.manual.isEmpty == true: client.move(entry, to: .manual, index: 0)
    case "up", "down":
      if let target = JamQueueDestination.step(entryID: entry.id, from: list, down: action == "down", in: current) {
        client.move(entry, to: target.list, index: target.index)
      }
    default:
      if let song { songAction(action, song) }
    }
  }

  private func performBehind(_ type: String, _ action: String, _ list: Behind, _ entry: QueueEntry) {
    guard let song = trackStore.summary(entry) else { return }
    guard ["play", "next", "last"].contains(action) else { songAction(action, song); return }
    guard client.connected, entry.isPlayable, song.playableInJam else { return }
    switch action {
    case "play" where list == .previous && type == "play": client.send(.playQueueEntry(entryId: entry.id))
    case "play": client.replay(song)
    case "last" where type == "swipe":
      if client.canEnqueue(1) { UISelectionFeedbackGenerator().selectionChanged() }
      client.appendFromQueue(.init(track: song))
    default:
      let placement: EnqueuePlacement = action == "next" ? .next : .last
      client.enqueueWithFeedback([.init(track: song)], placement: placement, songs: [song])
    }
  }

  private func move(_ move: JamListMove) {
    // UIKit drops its pending snapshot after a reorder. As in useListData's
    // resync, put the current order back even if a peer invalidated this drop.
    orderRequest += 1
    guard client.connected, let drop = client.live?.queueDrop(move.item, from: move.fromSection,
                                                             into: move.section, after: move.after) else { return }
    UISelectionFeedbackGenerator().selectionChanged()
    client.move(drop.entry, to: drop.target.list, index: drop.target.index)
  }
}
