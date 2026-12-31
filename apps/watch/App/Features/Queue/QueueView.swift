import SwiftUI

/**
 * Up next, laid out as Apple's Playing Next: the device the music plays on when it isn't this
 * watch (a tap opens the devices), Shuffle, Repeat and Autoplay as three wide pills over the song playing, then Next in queue
 * (the songs queued by hand, with Clear), Next from <what plays> and the Autoplay suggestions.
 * What already played is a page of its own, behind the clock button by the clock
 * (`QueueHistoryView`). A tap plays a row and goes back to Now Playing (a swipe to the right
 * does nothing: `TapRow`); a swipe to the left offers Remove (with Undo on the toast; a full swipe removes), Play Next and the song's menu;
 * the grip says a row can move, and holding it picks it up. It is the page below Now Playing
 * (`navigator.openPlayer(.queue)`).
 */
struct QueueView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    let state = app.snapshot.session
    QueueList(current: state.current, context: state.context, shuffle: state.shuffle, repeatMode: state.repeat,
              autoplayOn: state.autoplay, remote: app.remoteDevice != nil || app.lostOutput != nil)
      .environment(\.queuePalette, app.playerPalette)
  }
}

extension EnvironmentValues {
  /// All queue rows share the playing cover's colours.
  @Entry var queuePalette = ArtworkPalette.neutral
}

// The outer view selects only the session fields the list displays. Changes to volume or
// the playback clock leave these inputs and the separately observed queue revision alone.
private struct QueueList: View {
  let current: QueueEntry?
  let context: PlaybackContext?
  let shuffle: Bool
  let repeatMode: RepeatMode
  let autoplayOn: Bool
  let remote: Bool
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// Rows drawn per part; a queue of thousands says how many more follow.
  private let shown = 150

  var body: some View {
    let queue = app.session?.session.queue ?? SessionQueue()
    let revision = app.queueRevision
    let nothing = current == nil && queue.manual.isEmpty && queue.queue.isEmpty

    List {
      // Where the music plays, when that is another device: on this watch the page opens as
      // Apple's does, the pills over the song playing and the first songs to come (the menu's
      // first row and Now Playing's chip say where it plays).
      if remote {
        QueueOutputRow()
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
      }
      QueueToggles(shuffle: shuffle, repeatMode: repeatMode, autoplay: autoplayOn)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 4, trailing: 0))
      if let current {
        currentRow(current, playing: app.playingNow)
      }
      if nothing {
        EmptyStateView(title: "Nothing up next", message: "Play an album, a playlist or a mix and its songs line up here.", symbol: "list.bullet")
          .listRowBackground(Color.clear)
      } else {
        if !queue.manual.isEmpty {
          header(QueueHeadings.manual, detail: QueueHeadings.count(queue.manual.count), action: HeaderAction(title: "Clear", spoken: "Clear queue") {
            withAnimation(Motion.snappy(reduceMotion)) { app.clearQueueOfferingUndo() }
          })
          rows(queue.manual, part: .manual)
        }
        let sourceExhausted = queue.queue.isEmpty && autoplayOn && (current?.autoplay == true || !queue.autoplayQueue.isEmpty)
        if !sourceExhausted {
          header(QueuePart.upNext.title(context), detail: upNextDetail(queue))
          rows(queue.queue, part: .upNext)
        }
        autoplay(queue: queue)
      }
    }
    .listStyle(.plain)
    .environment(\.defaultMinListRowHeight, 10)
    // Scrolled at large text sizes, rows and headings fade away under the clock rather than read beneath the X and History.
    .modifier(BarFadeMask())
    .animation(Motion.snappy(reduceMotion), value: revision)
    .animation(Motion.snappy(reduceMotion), value: app.currentEntryId)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        NavigationLink {
          QueueHistoryView()
        } label: {
          Image(systemName: "clock.arrow.circlepath")
        }
        .accessibilityLabel("History")
        .accessibilityIdentifier("queue-history")
      }
    }
    .accessibilityIdentifier("queue")
  }

  // MARK: Rows

  private func currentRow(_ entry: QueueEntry, playing: Bool) -> some View {
    // The song playing is Now Playing: back to it.
    let summary = app.summary(of: entry)
    return TapRow(action: { navigator.showNowPlaying() }) {
      QueueRow(entry: entry, summary: summary, current: true, playing: playing, playable: app.canPlay(entry, summary: summary))
    }
    .listRowBackground(QueueRowBackground(current: true))
    .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 8))
    .accessibilityHint("Shows Now Playing")
    .accessibilityIdentifier("queue-current")
    .modifier(QueueRowMenu(summary: summary))
  }

  @ViewBuilder
  private func rows(_ entries: [QueueEntry], part: QueuePart) -> some View {
    let movable = part.isMovable && entries.count > 1 && !shuffle
    ForEach(entries.prefix(shown).enumerated(), id: \.element.id) { index, entry in
      let summary = app.summary(of: entry)
      let playable = app.canPlay(entry, summary: summary)
      TapRow(action: { play(entry, summary: summary, playable: playable) }) {
        QueueRow(entry: entry, summary: summary, current: false, playing: false, playable: playable, faded: part == .history || part == .previous, movable: movable)
      }
      .listRowBackground(QueueRowBackground(current: false))
      .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 8))
      .accessibilityIdentifier("queue-\(part.rawValue)-\(index)")
      .accessibilityHint(movable ? "Hold, then drag to move it" : "")
      // All on the trailing edge: in the player's pager watchOS does not hand a rightward swipe
      // to a row. A full swipe removes.
      .swipeActions(edge: .trailing, allowsFullSwipe: part.isMovable) {
        if part.isMovable {
          Button(role: .destructive) { remove(entry, summary: summary) } label: {
            Label("Remove", systemImage: "minus.circle")
          }
          .tint(Theme.danger)
        }
        if part.isMovable, let summary, playable, !(part == .manual && index == 0) {
          Button { playNext(entry, summary: summary, part: part) } label: {
            Label("Play next", systemImage: "text.line.first.and.arrowtriangle.forward")
          }
          .tint(Theme.accent)
        }
        if let summary {
          Button { navigator.showMenu(.track(summary)) } label: { Label("More", systemImage: "ellipsis") }
            .tint(Theme.surface)
        }
      }
      .accessibilityActions {
        if part.isMovable, let summary, playable {
          Button("Play next") { playNext(entry, summary: summary, part: part) }
        }
        if part.isMovable { Button("Remove from queue") { remove(entry, summary: summary) } }
        if movable, index > 0 { Button("Move up") { app.moveInQueue(entry.id, to: index - 1) } }
        if movable, index < entries.count - 1 { Button("Move down") { app.moveInQueue(entry.id, to: index + 1) } }
        if let summary { Button("More") { navigator.showMenu(.track(summary)) } }
      }
    }
    .onMove(perform: movable ? { (from: IndexSet, to: Int) in move(entries, from: from, to: to) } : nil)
    if entries.count > shown {
      Text("\(QueueHeadings.count(entries.count - shown)) more")
        .font(.footnote)
        .foregroundStyle(Theme.secondary)
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
    }
  }

  @ViewBuilder
  private func autoplay(queue: SessionQueue) -> some View {
    let on = autoplayOn
    header("Autoplay", detail: on ? "Similar music will keep playing" : "Turn on Autoplay to keep listening", symbol: "infinity", quiet: !on)
    if on { rows(queue.autoplayQueue, part: .autoplay) }
  }

  private func header(_ title: String, detail: String?, symbol: String? = nil, quiet: Bool = false, action: HeaderAction? = nil) -> some View {
    QueueHeader(title: title, detail: detail, symbol: symbol, quiet: quiet, action: action)
      .listRowBackground(Color.clear)
      .listRowInsets(EdgeInsets(top: 10, leading: 12, bottom: 0, trailing: 8))
  }

  private func upNextDetail(_ queue: SessionQueue) -> String? {
    if !queue.queue.isEmpty { return QueueHeadings.count(queue.queue.count) }
    return queue.manual.isEmpty ? "Songs you queue appear here." : nil
  }

  // MARK: Actions

  private func play(_ entry: QueueEntry, summary: TrackSummary?, playable: Bool) {
    guard playable else {
      Haptics.failure()
      app.notice = Notice(summary.flatMap { app.grayReason($0) } ?? (entry.blocked == true ? "Blocked" : "Not available"), kind: .info, symbol: "nosign")
      return
    }
    withAnimation(Motion.snappy(reduceMotion)) { app.jump(to: entry.id) }
    Haptics.start()
    navigator.showNowPlaying()
  }

  /// A song queued by hand moves to the front; one of the list or the suggestions is queued by hand first.
  private func playNext(_ entry: QueueEntry, summary: TrackSummary, part: QueuePart) {
    withAnimation(Motion.snappy(reduceMotion)) {
      if part == .manual {
        app.moveInQueue(entry.id, to: 0)
        app.notice = Notice("Playing next", kind: .success, symbol: "text.line.first.and.arrowtriangle.forward")
        Haptics.success()
      } else {
        app.removeFromQueue(entry.id)
        app.playNext([summary])
      }
    }
  }

  private func remove(_ entry: QueueEntry, summary: TrackSummary?) {
    withAnimation(Motion.snappy(reduceMotion)) { app.removeFromQueueOfferingUndo(entry.id, title: summary?.title) }
  }

  private func move(_ entries: [QueueEntry], from: IndexSet, to: Int) {
    guard let source = from.first, entries.indices.contains(source) else { return }
    // `onMove` counts the destination before the row leaves; the session counts after.
    let index = to > source ? to - 1 : to
    guard index != source else { return }
    app.moveInQueue(entries[source].id, to: index)
    Haptics.tap()
  }
}

/// A heading's button (Clear).
struct HeaderAction {
  let title: String
  let spoken: String
  let perform: () -> Void
}

/// The parts of the queue a row can be in.
enum QueuePart: String {
  case history, previous, manual, upNext, autoplay

  /// Rows the session can move and remove (what already played stays as it was).
  var isMovable: Bool { self == .manual || self == .upNext || self == .autoplay }

  func title(_ context: PlaybackContext?) -> String {
    switch self {
    case .history: "History"
    case .previous: QueueHeadings.previousFrom(context)
    case .manual: QueueHeadings.manual
    case .upNext: QueueHeadings.nextFrom(context)
    case .autoplay: "Autoplay"
    }
  }
}

// MARK: Pieces

/// Where the music plays, at the top of Up next: one tap from the player to the devices.
struct QueueOutputRow: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @Environment(\.queuePalette) private var palette
  @State private var output = AudioOutput.shared

  var body: some View {
    let remote = app.remoteDevice
    let lost = app.lostOutput
    let name = remote?.name ?? lost?.name ?? output.name
    let symbol = remote.map { deviceKindSymbol($0.kind) } ?? lost.map { deviceKindSymbol($0.kind) } ?? output.symbol
    let state: String = if app.isOffline && !app.playsHere {
      "Offline ·"
    } else if let lost {
      lost.reconnecting ? "Reconnecting to" : "Disconnected:"
    } else {
      "\(app.playingNow ? "Playing" : "Paused") on"
    }
    Button { navigator.show(.devices) } label: {
      HStack(spacing: 8) {
        Image(systemName: symbol)
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(remote == nil ? .white : palette.tint)
          .frame(width: ScreenSize.isCompact ? 18 : 22)
        VStack(alignment: .leading, spacing: 0) {
          Text(state)
            .font(.caption2)
            .foregroundStyle(palette.secondary)
          Text(name).lineLimit(2)
          .font(.footnote.weight(.semibold))
          .foregroundStyle(.white)
        }
        Spacer(minLength: 2)
        Image(systemName: "chevron.forward")
          .font(.system(size: 11, weight: .bold))
          .foregroundStyle(.white.opacity(0.5))
      }
      .padding(.horizontal, ScreenSize.isCompact ? 9 : 12)
      .padding(.vertical, 6)
      .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
      .background(CoverPlatter(), in: RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
      .contentShape(RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
    }
    .buttonStyle(PlainRowStyle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(state), \(name)")
    .accessibilityHint("Shows the playback devices")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("queue-output")
  }
}

/// Shuffle, Repeat and Autoplay: three wide pills, filled light when on, as Apple's.
struct QueueToggles: View {
  let shuffle: Bool
  let repeatMode: RepeatMode
  let autoplay: Bool
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(spacing: ScreenSize.isCompact ? 5 : 6) {
      QueueToggle(symbol: "shuffle", label: "Shuffle", on: shuffle, identifier: "toggle-shuffle") {
        app.setShuffle(!shuffle)
      }
      QueueToggle(
        symbol: repeatMode == .one ? "repeat.1" : "repeat",
        label: "Repeat", value: repeatMode == .off ? "Off" : repeatMode == .all ? "All" : "One",
        on: repeatMode != .off, identifier: "toggle-repeat"
      ) {
        app.setRepeat(repeatMode == .off ? .all : repeatMode == .all ? .one : .off)
      }
      QueueToggle(symbol: "infinity", label: "Autoplay", on: autoplay, identifier: "toggle-autoplay") {
        app.setAutoplay(!autoplay)
      }
    }
    .padding(.horizontal, 2)
  }
}

private struct QueueToggle: View {
  let symbol: String
  let label: String
  var value: String?
  let on: Bool
  let identifier: String
  let action: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: ScreenSize.isCompact ? 16 : 18, weight: .semibold))
        .contentTransition(.symbolEffect(.replace))
        .foregroundStyle(on ? Color.black.opacity(0.82) : .white)
        .frame(maxWidth: .infinity, minHeight: ScreenSize.isCompact ? 34 : 40)
        // Off: the platter every row over the cover has; on: filled light, as Apple's.
        .background {
          RoundedRectangle(cornerRadius: 13, style: .continuous)
            .fill(on ? AnyShapeStyle(Color.white.opacity(0.9)) : AnyShapeStyle(CoverPlatter()))
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(PlainRowStyle())
    .animation(Motion.snappy(reduceMotion), value: on)
    .sensoryFeedback(.selection, trigger: on)
    .accessibilityLabel(label)
    .accessibilityValue(value ?? (on ? "On" : "Off"))
    .accessibilityAddTraits(on ? .isSelected : [])
    .accessibilityIdentifier(identifier)
  }
}

/// A heading over a part of the queue: its name, a line under it, and Clear where it applies.
/// Its glyph and Clear take the cover's tint, as the rest of the player does, not the app's lavender.
struct QueueHeader: View {
  let title: String
  var detail: String?
  var symbol: String?
  var quiet = false
  var action: HeaderAction?
  @Environment(\.queuePalette) private var palette

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 4) {
          if let symbol {
            Image(systemName: symbol).font(.footnote.weight(.bold)).foregroundStyle(quiet ? Theme.quiet : palette.tint)
          }
          Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.white)
            .lineLimit(2)
        }
        if let detail {
          Text(detail).font(.caption2).foregroundStyle(.white.opacity(0.6)).lineLimit(2)
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      Spacer(minLength: 4)
      if let action {
        Button(action.title, action: action.perform)
          .font(.footnote.weight(.semibold))
          .foregroundStyle(palette.tint)
          .buttonStyle(.plain)
          .accessibilityLabel(action.spoken)
          .accessibilityIdentifier("queue-clear-\(title)")
      }
    }
  }
}

/**
 * A song of the queue: a small cover (moving bars over it when it plays), the title on one
 * line cut in the middle as Apple's are, the artist, and whether it is on the watch. A row
 * whose song has not arrived yet holds its place.
 */
struct QueueRow: View {
  let entry: QueueEntry
  let summary: TrackSummary?
  let current: Bool
  let playing: Bool
  let playable: Bool
  var faded = false
  /// Holding it moves it: a grip at the trailing edge says so. Not on 40 and 41 mm, where the grip's
  /// width would break a one-word title over two lines ("Hypna-gogia"); holding still moves the row.
  var movable = false
  @Environment(AppModel.self) private var app
  @Environment(\.queuePalette) private var palette
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let download = summary.map { app.downloadState(of: $0) } ?? .none
    // A long title takes a second line (a third at accessibility sizes) rather than losing letters.
    let lines = typeSize.isAccessibilitySize ? 3 : 2
    let gray = !playable
    // At accessibility sizes on smaller watches the cover goes above the title, as the system's own
    // lists put their icons, so the title has the row's whole width ("Timetable" stays whole).
    let stacked = typeSize.isAccessibilitySize && ScreenSize.isSmallOrRegular
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
    layout {
      CoverView(artwork: summary?.album?.artwork, points: 32, cornerRadius: Theme.thumbRadius, faded: gray)
        .frame(width: 32, height: 32)
        .overlay {
          if current {
            RoundedRectangle(cornerRadius: Theme.thumbRadius, style: .continuous).fill(.black.opacity(0.42))
            EqualizerBars(playing: playing, color: .white).frame(width: 14, height: 12)
          }
        }
        .opacity(faded && !gray ? 0.8 : 1)
      if let summary {
        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: 3) {
            Text(summary.title)
              .font(.system(.body, weight: current ? .semibold : .regular))
              .lineLimit(lines)
              .layoutPriority(1)
            if summary.explicit == true { ExplicitBadge(color: .white.opacity(0.6)) }
          }
          .foregroundStyle(gray ? Theme.quiet : .white.opacity(faded ? 0.82 : 1))
          // The download glyph ends this line, as on the other song rows, so the title has the
          // row's whole width and a long word is not split on the small watches.
          HStack(spacing: 4) {
            Text(summary.artistCredit)
              .font(.footnote)
              .foregroundStyle(gray ? Theme.quiet.opacity(0.8) : palette.secondary)
              .lineLimit(lines - 1)
            Spacer(minLength: 0)
            DownloadGlyph(state: download, color: .white.opacity(0.55), size: 12)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        VStack(alignment: .leading, spacing: 5) {
          Capsule().fill(.white.opacity(0.16)).frame(width: 84, height: 9)
          Capsule().fill(.white.opacity(0.09)).frame(width: 54, height: 7)
        }
        .shimmering()
      }
      if !stacked { Spacer(minLength: 2) }
      if movable, !ScreenSize.isCompact {
        Image(systemName: "line.3.horizontal")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(.white.opacity(0.42))
          .accessibilityHidden(true)
      }
    }
    .padding(.vertical, 7)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label(gray: gray, download: download))
    .accessibilityAddTraits(.isButton)
  }

  private func label(gray: Bool, download: DownloadState) -> String {
    guard let summary else { return "Loading song" }
    var parts = [summary.title, summary.artistCredit]
    if summary.explicit == true { parts.append("Explicit") }
    if current { parts.append(playing ? "Now playing" : "Paused") }
    if let download = download.label { parts.append(download) }
    if gray { parts.append(app.grayReason(summary) ?? (entry.blocked == true ? "Blocked" : "Not available")) }
    return parts.filter { !$0.isEmpty }.joined(separator: ", ")
  }
}

/// A row's platter: Apple's translucent rounded rows, a little brighter for the song playing.
struct QueueRowBackground: View {
  let current: Bool

  var body: some View {
    RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous)
      .fill(CoverPlatter(raised: current))
      .padding(.vertical, 2.5)
  }
}

/// The song playing's row has its menu on a long press, as the other rows do on a swipe.
private struct QueueRowMenu: ViewModifier {
  let summary: TrackSummary?
  @Environment(Navigator.self) private var navigator

  func body(content: Content) -> some View {
    if let summary {
      content
        .swipeActions(edge: .trailing) {
          Button { navigator.showMenu(.track(summary)) } label: { Label("More", systemImage: "ellipsis") }
            .tint(Theme.surface)
        }
        .accessibilityAction(named: "More") { navigator.showMenu(.track(summary)) }
    } else {
      content
    }
  }
}

extension AppModel {
  func canPlay(_ entry: QueueEntry, summary: TrackSummary?) -> Bool {
    entry.isPlayable && (summary.map { canPlay($0) } ?? true)
  }

  /// Forgets what this account played in the session (the History part of Playing Next).
  func clearHistory() { session?.dispatch(.clearHistory) }

  /// Removes a song from the queue; the toast that says so can put it back.
  func removeFromQueueOfferingUndo(_ entryId: String, title: String?) {
    guard let commandId = session?.dispatch(.removeFromQueue(entryId: entryId)) else { return }
    Haptics.tap()
    // The iPhone's words, with the song on a quieter line where there is room for it.
    notice = Notice("Removed from queue", kind: .success, symbol: "minus.circle", action: undoAction(commandId), short: "Removed", detail: title)
  }

  /// Empties Next in queue; the toast can bring the songs back.
  func clearQueueOfferingUndo() {
    guard let commandId = session?.dispatch(.clearQueue) else { return }
    Haptics.success()
    notice = Notice("Queue cleared", kind: .success, symbol: "xmark.circle", action: undoAction(commandId), short: "Cleared")
  }

  /// Undo for a queue edit the session keeps (`undo` names it by its command's id); nil when it can't.
  private func undoAction(_ commandId: String) -> Notice.Action? {
    guard snapshot.canUndo else { return nil }
    return Notice.Action(title: "Undo") { [weak self] in
      guard let self, self.session?.dispatch(.undo(commandId: commandId)) != nil else { return }
      Haptics.success()
    }
  }

  /// Says something to VoiceOver now.
  func accessibilityAnnounce(_ text: String) {
    AccessibilityNotification.Announcement(text).post()
  }
}
