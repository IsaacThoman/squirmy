import SwiftUI

/// The current song scrolls with the queue, below the songs played since Listen Together started.
/// What the host played before that is private.
struct JamQueue: View {
  let live: JamSnapshot
  let paneWidth: CGFloat
  let motion: JamPlayerMotion
  let selected: Bool
  let browse: (JamPage?) -> Void
  let session: () -> Void
  let showArtwork: () -> Void
  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var trackStore: JamTrackStore
  private var source = JamListSource()

  @State private var homeRequest = 0

  private let now = "now"

  /// What lies above the current song. Its rows never move, and one song can be in both a list
  /// here and one that plays next, so their ids have a prefix.
  private enum Behind: String, CaseIterable {
    case history, previous
    var prefix: String { self == .history ? "h:" : "p:" }

    func entries(in live: JamSnapshot) -> [QueueEntry] {
      self == .history ? live.behind.history : live.behind.previous
    }

    static func entry(_ item: String, in live: JamSnapshot?) -> (list: Behind, entry: QueueEntry)? {
      guard let live, let list = allCases.first(where: { item.hasPrefix($0.prefix) }),
            let entry = list.entries(in: live).first(where: { $0.id == item.dropFirst(2) }) else { return nil }
      return (list, entry)
    }
  }

  private var player: JamPlayerMenu {
    JamPlayerMenu(source: source, live: live, browse: browse, session: session)
  }

  var body: some View {
    JamNativeList(content: content, slots: [
      "empty": AnyView(RemoteEmpty(title: "Nothing in Queue", symbol: "music.note.list", message: "") {
        Button("Search Music") { browse(nil) }.buttonStyle(.bordered)
      })
    ], pinned: true, textStep: paneWidth == 0 ? 0 : paneWidth >= 400 ? 2 : 1,
       headerMode: "soft", homeRequest: homeRequest, nowPlayingRowShown: paneWidth > 0 || motion.onQueue,
       onShift: paneWidth > 0 ? nil : { motion.readShift = $0 }, onMove: move, onRange: hydrate,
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

  private var content: JamListContent {
    var content = JamListContent()
    let state = live.state
    content.home = paneWidth > 0 ? "toggles" : now
    content.bottomPadding = 8
    for list in Behind.allCases {
      let entries = list.entries(in: live)
      guard !entries.isEmpty else { continue }
      let header = "heading:\(list.rawValue)"
      let title = list == .history ? "History" : live.state.context?.title.map { "Previous from: \($0)" } ?? "Previous"
      content.items[header] = ItemContent(kind: "heading", title: title)
      content.addSection(list.rawValue, items: entries.map { list.prefix + $0.id }, header: header, kind: "queue",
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
      let entries = entries(list)
      let suggestions = list == .autoplayQueue
      guard suggestions || !entries.isEmpty else { continue }
      let header = "heading:\(list.rawValue)"
      content.items[header] = heading(list, count: entries.count)
      let pin = PinSpec(below: "toggles", limit: suggestions ? "none" : "section", fades: !suggestions)
      content.addSection(list.rawValue, items: entries.map(\.id), header: header, kind: "queue", headerKind: "heading",
                         inset: 24, reorder: reorder && !entries.isEmpty, moveGroup: "upcoming", clip: true, pin: pin)
    }
    if live.visibleCount == 0 { content.addSection("empty", slot: "empty") }
    for id in ["last", "end"] {
      content.swipes[id] = SwipeSpec(id: id, title: id == "last" ? "Add to queue" : "Move to end",
                                     icon: "text.line.last.and.arrowtriangle.forward", tint: "#3D826D", destructive: nil)
    }
    content.swipes["remove"] = SwipeSpec(id: "remove", title: "Remove from queue", icon: "trash", tint: nil, destructive: true)
    content.fullSwipe = ["leading", "trailing"]
    content.windowedItems = rows
    content.menu = menu
    content.action = perform
    return content
  }

  private var nowPlaying: ItemContent {
    let song = client.currentSummary
    let title = song?.title ?? (live.state.current == nil ? "Not Playing" : "")
    let status = client.confirmation ?? live.playbackStatus
    let detail = song?.artistCredit ?? ""
    let undo = client.confirmation != nil && client.undoID != nil
    return ItemContent(kind: "nowPlaying", title: title, detail: detail,
                       cover: client.artworkAPI.cover(song?.album?.artwork, size: 600),
                       label: [title, status ?? detail].filter { !$0.isEmpty }.joined(separator: ", "),
                       menu: true, menuLabel: "Song options", status: status, statusAction: undo ? "Undo" : nil,
                       heart: song.flatMap { source.heart(.track($0)) }, links: !player.links.isEmpty,
                       linksHint: "Shows the album and artist")
  }

  private func heading(_ list: UpcomingList, count: Int) -> ItemContent {
    switch list {
    case .manual:
      ItemContent(kind: "heading", title: "Next in queue", detail: plural(count, "song"),
                  action: HeaderActionSpec(id: "clear", label: "Clear", spoken: "Clear queue"))
    case .queue:
      ItemContent(kind: "heading", title: live.state.context?.title.map { "Next from: \($0)" } ?? "Next up",
                  detail: plural(count, "song"))
    case .autoplayQueue:
      ItemContent(kind: "heading", title: "Autoplay",
                  detail: live.state.autoplay ? "Similar music will keep playing" : "Turn on Autoplay to keep listening",
                  symbol: "infinity", symbolTone: live.state.autoplay ? nil : "quiet")
    }
  }

  private func entries(_ list: UpcomingList) -> [QueueEntry] {
    guard let queue = live.queue, live.visibleLists.contains(list) else { return [] }
    return list.entries(in: queue)
  }

  /// Only fetch summaries around the viewport. A drag or a library change
  /// may invalidate visible rows even when their indices stay the same.
  private func hydrate(_ ranges: [String: [Int]]) {
    for list in Behind.allCases {
      let items = list.entries(in: live)
      for index in behind(ranges[list.rawValue], items.count) { client.request(items[index]) }
    }
    for list in live.visibleLists {
      guard let range = ranges[list.rawValue], let first = range.first, let last = range.last else { continue }
      let items = entries(list)
      let start = min(items.count, max(0, first - 12))
      for index in start..<max(start, min(items.count, last + 13)) { client.request(items[index]) }
    }
  }

  /// The list opens at the end of these rows, before it has reported a range.
  private func behind(_ range: [Int]?, _ count: Int) -> Range<Int> {
    JamBrowseLayout.window(range ?? [max(0, count - 24), max(0, count - 1)], count: count)
  }

  private func rows(_ ranges: [String: [Int]]) -> [String: ItemContent] {
    var result = [String: ItemContent]()
    for list in Behind.allCases {
      let items = list.entries(in: live)
      for index in behind(ranges[list.rawValue], items.count) {
        result[list.prefix + items[index].id] = row(items[index], leading: { $0 ? ["last"] : [] }, trailing: [], actions: [])
      }
    }
    let members = Dictionary(live.members.map { ($0.userId, $0.name) }, uniquingKeysWith: { first, _ in first })
    let lists = live.visibleLists.filter { !entries($0).isEmpty }
    for list in lists {
      let items = entries(list)
      for index in JamBrowseLayout.window(ranges[list.rawValue], count: items.count) {
        let entry = items[index]
        let added = list == .manual ? entry.addedBy.flatMap { members[$0] }.map { "Added by \($0)" } : nil
        var actions: [AccessibilityActionSpec] = []
        if index > 0 || list != lists.first { actions.append(.init(id: "up", title: "Move Up")) }
        if index < items.count - 1 || list != lists.last { actions.append(.init(id: "down", title: "Move Down")) }
        result[entry.id] = row(entry, added: added, leading: { canPlay in
          list == .manual ? (index + 1 < items.count ? ["end"] : []) : (canPlay ? ["last"] : [])
        }, trailing: ["remove"], actions: actions)
      }
    }
    return result
  }

  private func row(_ entry: QueueEntry, added: String? = nil, leading: (_ canPlay: Bool) -> [String], trailing: [String],
                   actions: [AccessibilityActionSpec]) -> ItemContent {
    let song = trackStore.summary(entry)
    let canPlay = entry.isPlayable && song?.playableInJam != false
    let title = song?.title ?? "Loading…"
    let credit = !entry.isPlayable || song?.playableInJam == false ? "Unavailable"
      : entry.state == .preparing ? "Preparing song…" : song?.artistCredit
    let detail = [credit, added].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    let failed = song != nil && !canPlay
    return ItemContent(
      kind: "queue", title: title, detail: detail, titleTone: song == nil ? "pending" : failed ? "faded" : nil,
      detailTone: failed ? "faded" : nil, faded: failed,
      cover: client.artworkAPI.cover(song?.album?.artwork, size: JamBrowseLayout.artworkSize(48, scale: source.displayScale)),
      label: [title, detail].filter { !$0.isEmpty }.joined(separator: ", "),
      menu: true, menuLabel: "More options for \(title)", actions: actions,
      leading: leading(canPlay), trailing: trailing, heart: song.flatMap { source.heart(.track($0), title: title) })
  }

  private func menu(_ item: String, _ name: String) -> [MenuEntry] {
    if item == now { return name == "links" ? player.links : player.options }
    if let row = Behind.entry(item, in: live) {
      let song = trackStore.summary(row.entry)
      let play: [MenuEntry] = song?.playableInJam == true && row.entry.isPlayable ? [.next, .last] : []
      return MenuEntry.sections(play: play, library: player.library(song), links: player.links(song), edit: [])
    }
    guard let row = live.upcoming(item) else { return [] }
    let list = row.list
    let song = trackStore.summary(row.entry)
    let play = row.canPlay(song) ? MenuEntry.queued(row) : []
    var edit = [MenuEntry]()
    if JamQueueDestination.step(entryID: item, from: list, down: false, in: live) != nil {
      edit.append(.action("up", "Move Up", "arrow.up"))
    }
    if JamQueueDestination.step(entryID: item, from: list, down: true, in: live) != nil {
      edit.append(.action("down", "Move Down", "arrow.down"))
    }
    if list != .manual && play.isEmpty {
      edit.append(.action("manual", "Move to Next", "text.insert"))
    } else if list == .manual && live.queue?.queue.isEmpty == false {
      edit.append(.action("queue", "Move to Up Next", "text.insert"))
    }
    edit.append(.action("remove", "Remove from Queue", "trash", destructive: true))
    return MenuEntry.sections(play: play, library: player.library(song), links: player.links(song), edit: edit)
  }

  private func perform(_ type: String, _ item: String, _ id: String?) {
    let action = id ?? type
    if item == now {
      if type == "play" { showArtwork() }
      else { player.perform(action) }
      return
    }
    if type == "toggle" {
      UISelectionFeedbackGenerator().selectionChanged()
      let state = live.state
      switch id {
      case "shuffle": client.send(.setShuffle(!state.shuffle, seed: randomSeed()))
      case "repeat": client.send(.setRepeat(state.repeat == .off ? .all : state.repeat == .all ? .one : .off))
      case "autoplay": client.send(.setAutoplay(!state.autoplay))
      default: break
      }
      return
    }
    if type == "header", item == "heading:manual", id == "clear" { client.send(.clearQueue); return }
    if let row = Behind.entry(item, in: client.live) { performBehind(action, row.list, row.entry); return }
    guard let row = client.live?.upcoming(item) else { return }
    let entry = row.entry, list = row.list
    let song = trackStore.summary(entry)
    switch action {
    case "play": client.playQueued(entry.id)
    case "remove": client.send(.removeFromQueue(entryId: entry.id))
    case "end" where list == .manual && row.canAppend:
      // The swipe reorders even an unavailable entry without playing it.
      client.move(entry, to: .manual, index: row.count - 1)
    case "last", "next":
      client.queue(entry.id, placement: action == "next" ? .next : .last)
    case "manual": client.move(entry, to: .manual, index: 0)
    case "queue": client.move(entry, to: .queue, index: 0)
    case "up", "down":
      if let target = JamQueueDestination.step(entryID: item, from: list, down: action == "down", in: live) {
        client.move(entry, to: target.list, index: target.index)
      }
    default:
      if let song { player.songAction(action, song) }
    }
  }

  private func performBehind(_ action: String, _ list: Behind, _ entry: QueueEntry) {
    guard let song = trackStore.summary(entry) else { return }
    guard ["play", "next", "last"].contains(action) else { player.songAction(action, song); return }
    guard entry.isPlayable, song.playableInJam else { return }
    switch action {
    case "play" where list == .previous: client.send(.playQueueEntry(entryId: entry.id))
    case "play":
      // As the phone's playNow: to the front of the queue, then on to it.
      client.send(.enqueue(tracks: [.init(track: song)], placement: .next), songs: [song])
      client.send(.next)
    default:
      let placement: EnqueuePlacement = action == "next" ? .next : .last
      client.send(.enqueue(tracks: [.init(track: song)], placement: placement), songs: [song])
    }
  }

  private func move(_ move: JamListMove) {
    guard let current = client.live, let from = UpcomingList(rawValue: move.fromSection),
          let list = UpcomingList(rawValue: move.section), let queue = current.queue,
          let entry = from.entries(in: queue).first(where: { $0.id == move.item }),
          let target = JamQueueDestination.place(entryID: entry.id, into: list, after: move.after, in: current) else { return }
    client.move(entry, to: target.list, index: target.index)
  }
}
