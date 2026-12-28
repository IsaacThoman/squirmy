import Combine
import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// Keep only a few invitations. A removed guest retains their revoked credential so
/// rescanning the same code can't silently turn them into a different participant.
struct JamMemory {
  private let defaults: UserDefaults
  private let key = "Squirmy.ListenTogether.joins"
  private let latest = "Squirmy.ListenTogether.resume"
  private let trustedKey = "Squirmy.ListenTogether.trusted"

  init(_ defaults: UserDefaults = .standard) { self.defaults = defaults }

  private var records: [[String: String]] { defaults.array(forKey: key) as? [[String: String]] ?? [] }
  private var trusted: [String] { defaults.stringArray(forKey: trustedKey) ?? [] }
  var lastURL: URL? { defaults.string(forKey: latest).flatMap(URL.init(string:)) }

  func isTrusted(_ origin: URL) -> Bool {
    trusted.contains(origin.absoluteString)
  }

  func trust(_ origin: URL) {
    let value = origin.absoluteString
    var saved = trusted.filter { $0 != value }
    saved.insert(value, at: 0)
    defaults.set(Array(saved.prefix(32)), forKey: trustedKey)
  }

  func token(for invite: JamInvitation) -> String? {
    records.first { $0["url"] == invite.url.absoluteString }?["token"]
  }

  func remember(_ invite: JamInvitation, token: String) {
    let keyURL = invite.url.absoluteString
    var saved = records.filter { $0["url"] != keyURL }
    saved.insert(["url": keyURL, "token": token], at: 0)
    defaults.set(Array(saved.prefix(8)), forKey: key)
    defaults.set(invite.invocationURL.absoluteString, forKey: latest)
  }

  func finish(_ invite: JamInvitation, removed: Bool) {
    if lastURL == invite.invocationURL || lastURL == invite.url { defaults.removeObject(forKey: latest) }
    if !removed {
      defaults.set(records.filter { $0["url"] != invite.url.absoluteString }, forKey: key)
    }
  }
}

/// An entry's album determines its cover. Repeated songs share a summary.
struct JamTrackKey: Hashable, Sendable, Encodable {
  let id: String
  let albumId: String?

  init(_ entry: QueueEntry) {
    id = entry.trackId
    albumId = entry.albumId
  }

  init(_ seed: QueueSeed) {
    id = seed.trackId
    albumId = seed.albumId
  }

  init(_ song: TrackSummary) {
    id = song.id
    albumId = song.album?.id
  }
}

/// Visible rows refresh their own metadata on a host Library change, without
/// refetching the entire queue or forgetting the artwork while they wait.
struct JamSummaryRequest: Hashable {
  let track: JamTrackKey?
  let revision: Int
}

/// Only changes to the visible actions should rebuild an open player menu.
/// A second play of the same song still needs handlers for the new entry.
enum JamMenuRevision: Equatable {
  case links(entry: String?, song: TrackSummary)
  case options(entry: String?, song: TrackSummary?, editableLibrary: String?, suggestions: Bool,
               library: Int, undo: String?, members: Int, rate: Double, timer: SleepTimer?, context: PlaybackContextType?)

  static func options(_ live: JamSnapshot, song: TrackSummary?, editableLibrary: String?,
                      suggestions: Bool, library: Int, undo: String?) -> Self {
    .options(entry: live.state.current?.id, song: song, editableLibrary: editableLibrary, suggestions: suggestions,
             library: library, undo: undo, members: live.members.count, rate: live.state.rate,
             timer: live.state.sleepTimer, context: live.state.context?.type)
  }
}

extension TrackSummary {
  /// The server masks on-demand and restricted tracks the host cannot play.
  var playableInJam: Bool { availability != .none && !blocked }
  var canSeedSimilar: Bool { !blocked && (availability == .server || availability == .remote) }
}

/// Focused observable store for hydrated queue track summaries so background
/// hydration batches do not invalidate unrelated playback or browser views.
@MainActor
final class JamTrackStore: ObservableObject {
  @Published private(set) var tracks = [JamTrackKey: TrackSummary]()

  func summary(_ entry: QueueEntry?) -> TrackSummary? {
    entry.flatMap { tracks[JamTrackKey($0)] }
  }

  /// Home keeps one row per queue entry, including duplicates. A placeholder
  /// is for display only and must never enter the library or summary cache.
  func preview(_ entry: QueueEntry) -> TrackSummary {
    var song = summary(entry) ?? TrackSummary(id: entry.trackId, title: "Loading…", artistCredit: "",
                                               durationMs: entry.durationMs)
    if !entry.isPlayable { song.availability = .none }
    return song
  }

  func contains(_ key: JamTrackKey) -> Bool {
    tracks[key] != nil
  }

  var count: Int { tracks.count }
  var keys: Dictionary<JamTrackKey, TrackSummary>.Keys { tracks.keys }

  /// Titles already on screen where the guest tapped. The host's own answer still wins.
  func introduce(_ songs: [TrackSummary]) {
    var missing = [JamTrackKey: TrackSummary]()
    for song in songs {
      let key = JamTrackKey(song)
      if tracks[key] == nil { missing[key] = song }
    }
    merge(missing)
  }

  func merge(_ updates: [JamTrackKey: TrackSummary]) {
    guard !updates.isEmpty else { return }
    tracks.merge(updates) { _, latest in latest }
  }

  func prune(keeping keep: Set<JamTrackKey>) {
    let filtered = tracks.filter { keep.contains($0.key) }
    if filtered.count != tracks.count { tracks = filtered }
  }

  func clear() {
    if !tracks.isEmpty { tracks.removeAll() }
  }
}

/// Focused observable store for optimistic heart overrides so tapping a heart
/// only invalidates heart controls rather than the entire view hierarchy.
@MainActor
final class JamHeartStore: ObservableObject {
  @Published private(set) var hearts: [String: Bool] = [:]
  @Published private var failures: [String: (saving: Bool, expiry: Task<Void, Never>)] = [:]
  let announcements = PassthroughSubject<String, Never>()

  struct Button {
    let selected: Bool
    let label: String
    let failed: Bool
    var icon: String { failed ? "exclamationmark.circle" : selected ? "heart.fill" : "heart" }
    var tone: String? { failed ? "danger" : selected ? "liked" : nil }
  }

  func button(_ item: JamSave, editable: Bool, library: String) -> Button {
    let selected = liked(item)
    if editable, let saving = failures[item.key]?.saving, saving != selected {
      return Button(selected: selected, label: item.heartFailure(saving: saving, library: library), failed: true)
    }
    return Button(selected: selected, label: item.heartLabel(liked: selected, editable: editable, library: library), failed: false)
  }

  /// A failure follows the recording across the row, mini-player and Now Playing.
  /// Only the latest intent can fail. A second tap may already have reversed it.
  @discardableResult
  func refuse(_ item: JamSave, saving: Bool, library: String, duration: Duration = .seconds(8)) -> Task<Void, Never>? {
    let key = item.key
    guard hearts[key] == saving else { return nil }
    set(key, liked: !saving)
    dismissFailure(key)
    let expiry = Task { [weak self] in
      do { try await Task.sleep(for: duration) } catch { return }
      guard !Task.isCancelled else { return }
      self?.failures[key] = nil
    }
    failures[key] = (saving, expiry)
    announcements.send(item.heartFailure(saving: saving, library: library))
    return expiry
  }

  func dismissFailure(_ key: String) {
    guard let failure = failures[key] else { return }
    failure.expiry.cancel()
    failures[key] = nil
  }

  func dismissFailures() {
    guard !failures.isEmpty else { return }
    for failure in failures.values { failure.expiry.cancel() }
    failures.removeAll()
  }

  func liked(_ item: JamSave) -> Bool { hearts[item.key] ?? item.liked }

  func value(for key: String) -> Bool? { hearts[key] }

  func set(_ key: String, liked: Bool) {
    if hearts[key] != liked { hearts[key] = liked }
  }

  func remove(_ key: String) {
    if hearts[key] != nil { hearts[key] = nil }
  }

  func retain(keys: Set<String>) {
    let filtered = hearts.filter { keys.contains($0.key) }
    if filtered.count != hearts.count { hearts = filtered }
  }

  func clear() {
    dismissFailures()
    if !hearts.isEmpty { hearts.removeAll() }
  }
}

@MainActor
final class JamClient: ObservableObject {
  let invitation: JamInvitation
  /// Tokenless artwork API isolated from `JamClient` observation updates.
  let artworkAPI: JamAPI
  let trackStore = JamTrackStore()
  let heartStore = JamHeartStore()
  private let listPlayback = JamListPlayback()
  private let memory: JamMemory
  private(set) var api: JamAPI
  private(set) var participant: String?
  private var commandTail: Task<Void, Never>?
  /// What the host last sent. `live` is this with our own unconfirmed edits on top.
  private var confirmed: JamSnapshot?
  private var edits = [JamPending]()
  private var confirmationID: String?
  private var clockOffset = 0.0
  private var hydration: Task<Void, Never>?
  private var pending = Set<JamTrackKey>()
  private var stale = Set<JamTrackKey>()
  private var heartWrites = Set<String>()

  @Published private(set) var live: JamSnapshot?
  @Published private(set) var currentSummary: TrackSummary?
  @Published private(set) var disconnected = false
  @Published private(set) var ended: JamFailure?
  private enum Undo { case keep, menu, inline, reset }
  private struct QueueEdit {
    let id: String
    let inline: Bool
    let expires = ContinuousClock.now + .seconds(15 * 60) // UNDO_KEEP_MS
  }
  @Published private var lastEdit: QueueEdit?
  var undoID: String? {
    guard let lastEdit, lastEdit.expires > .now else { return nil }
    return lastEdit.id
  }
  @Published private(set) var confirmation: String?
  private(set) var confirmationDetail: String?
  private(set) var confirmationPlaylistID: String?
  var confirmationAction: String? {
    guard confirmation != nil else { return nil }
    if confirmationPlaylistID != nil { return "Open" }
    return lastEdit?.inline == true && confirmationID != nil && confirmationID == undoID ? "Undo" : nil
  }
  var spokenConfirmation: String? {
    guard let confirmation else { return nil }
    return confirmationDetail.map { "\(confirmation). \($0)" } ?? confirmation
  }
  @Published private(set) var libraryRevision = 0
  private var nextLibraryRead = ContinuousClock.now
  private var lastSimilar: (seed: JamSimilarSeed, detail: MixDetail)?
  private var pressedAlbum: (id: String, request: Task<AlbumDetail?, Never>, expiry: Task<Void, Never>)?
  @Published var playlistPicker: JamPlaylistPicker?
  @Published var trackSheet: JamTrackSheet?
  @Published var notice: String?
  private var dismiss: Task<Void, Never>?

  init(_ invitation: JamInvitation, memory: JamMemory = JamMemory(), session: URLSession? = nil) {
    self.invitation = invitation
    self.memory = memory
    api = JamAPI(invitation, session: session)
    artworkAPI = JamAPI(invitation, session: session)
  }

  var name: String? { live?.members.first { $0.userId == participant }?.name }
  var connected: Bool { live != nil && !disconnected && ended == nil }
  var canEditLibrary: Bool { connected && live?.allowLibraryEdits == true }
  var canSuggest: Bool { connected && live?.supportsSimilarSongs == true }
  var hostLibrary: String { "\(live?.hostName ?? "Host")’s Library" }

  func position(at date: Date) -> Double {
    guard let live else { return 0 }
    return positionAt(live.state, date.timeIntervalSince1970 * 1000 + clockOffset)
  }

  var serverNow: Double { Date().timeIntervalSince1970 * 1000 + clockOffset }

  nonisolated static func retryDelay(for error: Error, fallback: TimeInterval, maximum: TimeInterval = 60) -> TimeInterval {
    guard let retryAfter = (error as? JamFailure)?.retryAfter else { return fallback }
    return min(max(retryAfter, fallback), maximum)
  }

  /// The SwiftUI scene owns this task. Waking starts with an immediate snapshot,
  /// then waits on the known version. A failed connection never replays edits.
  func follow() async {
    if !pending.isEmpty { scheduleHydration() }
    var wait = false
    var retry = 1
    while !Task.isCancelled && ended == nil {
      do {
        let update: JamSnapshot
        if api.token == nil {
          let joined = try await api.join(resume: memory.token(for: invitation))
          guard ended == nil, !Task.isCancelled else { return }
          api.token = joined.guestToken
          participant = joined.participantId
          memory.remember(invitation, token: joined.guestToken)
          update = joined.snapshot
        } else {
          update = try await api.snapshot(after: wait ? confirmed?.version : nil, queueVersion: confirmed?.queueVersion,
                                          libraryVersion: confirmed?.libraryVersion)
        }
        guard !Task.isCancelled && ended == nil else { return }
        try accept(update, received: Date())
        if disconnected {
          if !pending.isEmpty { scheduleHydration() }
          disconnected = false
        }
        retry = 1
        wait = true
      } catch {
        if Task.isCancelled || ended != nil { return }
        if let failure = error as? JamFailure, failure.terminal {
          finish(failure)
          return
        }
        if !disconnected {
          listPlayback.cancelAll()
          disconnected = true
        }
        // Never replay a tap into someone else's music when the connection returns.
        if !edits.isEmpty {
          let dropped = Set(edits.map(\.id))
          edits.removeAll()
          if let undoID, dropped.contains(undoID) { lastEdit = nil }
          if let confirmationID, dropped.contains(confirmationID) { confirm(nil) }
          publish()
        }
        wait = false
        try? await Task.sleep(for: .seconds(Self.retryDelay(for: error, fallback: Double(retry))))
        retry = min(retry * 2, 10)
      }
    }
  }

  func accept(_ update: JamSnapshot, received: Date) throws {
    guard update.version >= (confirmed?.version ?? -1),
          (update.libraryVersion ?? -1) >= (confirmed?.libraryVersion ?? -1) else { return }
    var complete = update
    if complete.queue == nil {
      guard let confirmed, confirmed.queueVersion == update.queueVersion else { throw URLError(.cannotParseResponse) }
      complete.queue = confirmed.queue
    }
    clockOffset = update.serverTime - received.timeIntervalSince1970 * 1000
    // An idle long poll still calibrates time. Avoid rebuilding the browser,
    // the player's hosted controls and every native list for a clock tick.
    if edits.isEmpty, var previous = confirmed {
      previous.serverTime = complete.serverTime
      if previous == complete { return }
    }
    if let entry = update.state.current, confirmed?.state.current?.state == .preparing && entry.state == .ready {
      request(entry, refresh: true)
    }
    if trackStore.count > 2_500, update.queueVersion != confirmed?.queueVersion, let queue = update.queue {
      let entries = UpcomingList.allCases.flatMap { $0.entries(in: queue) } + queue.history + queue.playedInCycle
      var keep = Set(entries.map(JamTrackKey.init))
      if let current = update.state.current { keep.insert(JamTrackKey(current)) }
      trackStore.prune(keeping: keep)
    }
    if let confirmed, update.libraryVersion != confirmed.libraryVersion || update.allowLibraryEdits != confirmed.allowLibraryEdits {
      refreshLibrary()
    }
    api.supportsLibraryFilters = complete.supportsLibraryFilters == true
    confirmed = complete
    // They run in order, so the latest one the host has includes the ones before it.
    if let applied = edits.lastIndex(where: { $0.id == complete.appliedCommandId }) { edits.removeFirst(applied + 1) }
    edits.removeAll { $0.version.map { $0 <= complete.version } ?? false }
    publish()
    if complete.allowLibraryEdits != true, playlistPicker != nil { playlistPicker = nil }
  }

  private func syncCurrentSummary() {
    let next = trackStore.summary(live?.state.current)
    if currentSummary != next { currentSummary = next }
  }

  func summaryRequest(_ entry: QueueEntry?) -> JamSummaryRequest {
    JamSummaryRequest(track: entry.map(JamTrackKey.init), revision: libraryRevision)
  }

  func summary(_ entry: QueueEntry?) -> TrackSummary? {
    trackStore.summary(entry)
  }

  /// Rows request only what is visible, including after a jump deep into a long queue.
  func request(_ entry: QueueEntry, refresh: Bool = false) {
    let key = JamTrackKey(entry)
    guard (refresh || !trackStore.contains(key) || stale.contains(key)) && api.token != nil else { return }
    pending.insert(key)
    scheduleHydration()
  }

  private func scheduleHydration() {
    guard hydration == nil else { return }
    hydration = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(20))
      await self?.hydrate()
    }
  }

  /// Artist pages reuse queue metadata. Only fill gaps in this room’s
  /// history, on demand and with the same batch limit as visible rows.
  func sharedSongs(_ keys: [JamTrackKey]) async throws -> [TrackSummary] {
    let revision = libraryRevision
    let missing = keys.filter { !trackStore.contains($0) || stale.contains($0) }
    for start in stride(from: 0, to: missing.count, by: 500) {
      let batch = Array(missing[start..<min(missing.count, start + 500)])
      guard try await hydrate(batch, revision: revision) else { throw CancellationError() }
    }
    return keys.compactMap { trackStore.tracks[$0] }
  }

  private func hydrate(_ batch: [JamTrackKey], revision: Int) async throws -> Bool {
    let answer = try await api.summaries(batch)
    try Task.checkCancellation()
    guard revision == libraryRevision, ended == nil else { return false }
    var updates = [JamTrackKey: TrackSummary]()
    // The API keeps request order but omits missing tracks, and follows merged ids.
    var index = 0
    for (requested, summary) in zip(answer.requestedIds, answer.tracks) {
      while index < batch.count && batch[index].id != requested { index += 1 }
      if index == batch.count { break }
      updates[batch[index]] = summary
      index += 1
    }
    for item in batch where updates[item] == nil {
      updates[item] = TrackSummary(id: item.id, title: "Song Unavailable", artistCredit: "", availability: .none)
    }
    stale.subtract(batch)
    trackStore.merge(updates)
    syncCurrentSummary()
    return true
  }

  private func hydrate() async {
    defer { hydration = nil }
    while !pending.isEmpty && !Task.isCancelled {
      let batch = Array(pending.prefix(500))
      pending.subtract(batch)
      do {
        let revision = libraryRevision
        if try await !hydrate(batch, revision: revision) {
          guard ended == nil else { return }
          pending.formUnion(batch)
        }
      } catch {
        if Task.isCancelled || ended != nil { return }
        if let failure = error as? JamFailure, failure.terminal {
          finish(failure)
          return
        }
        pending.formUnion(batch)
        let delay = Self.retryDelay(for: error, fallback: 3)
        Task { [weak self] in
          try? await Task.sleep(for: .seconds(delay))
          if let self, self.connected { self.scheduleHydration() }
        }
        return
      }
    }
  }

  /// Start the guest read on touch-down, before the cell decides between
  /// a tap and a scroll. Only the next matching open can consume it.
  func prefetchAlbum(_ id: String) {
    guard connected, pressedAlbum?.id != id else { return }
    discardPressedAlbum()
    let request = Task { [api] in try? await api.album(id, wait: false) }
    let expiry = Task { [weak self] in
      try? await Task.sleep(for: .seconds(2))
      if !Task.isCancelled { self?.discardPressedAlbum() }
    }
    pressedAlbum = (id, request, expiry)
  }

  private func discardPressedAlbum() {
    pressedAlbum?.expiry.cancel()
    pressedAlbum?.request.cancel()
    pressedAlbum = nil
  }

  func album(_ id: String, wait: Bool, maximum: Int = JamDetailWait.maximum) async throws -> AlbumDetail {
    if !wait, let press = pressedAlbum, press.id == id {
      let revision = libraryRevision
      pressedAlbum = nil
      press.expiry.cancel()
      let detail = await withTaskCancellationHandler {
        await press.request.value
      } onCancel: { press.request.cancel() }
      try Task.checkCancellation()
      guard ended == nil, libraryRevision == revision else { throw CancellationError() }
      if let detail { return detail }
    }
    return try await api.album(id, wait: wait, maximum: maximum)
  }

  /// Opening See All uses exactly the same order and cover as the rail.
  /// Keep one result per guest and discard it when the Library changes.
  func similarMix(_ seed: JamSimilarSeed) async throws -> MixDetail {
    guard canSuggest else { throw URLError(.notConnectedToInternet) }
    if let lastSimilar, lastSimilar.seed == seed { return lastSimilar.detail }
    let revision = libraryRevision
    try await waitForLibraryEdits(revision)
    let detail = try await api.similar(seed)
    try Task.checkCancellation()
    guard ended == nil, revision == libraryRevision else { throw CancellationError() }
    lastSimilar = (seed, detail)
    return detail
  }

  /// Saving a mix creates a playlist and populates it in two consecutive
  /// writes. Let their notifications settle before reloading an open page.
  /// Hearts and playback update immediately, as do the initial page loads.
  func waitForLibraryEdits(_ revision: Int) async throws {
    if ContinuousClock.now < nextLibraryRead {
      try await Task.sleep(until: nextLibraryRead, clock: .continuous)
    }
    try Task.checkCancellation()
    guard ended == nil, revision == libraryRevision else { throw CancellationError() }
  }

  private func refreshLibrary() {
    nextLibraryRead = .now.advanced(by: .milliseconds(120))
    discardPressedAlbum()
    lastSimilar = nil
    stale = Set(trackStore.keys)
    heartStore.retain(keys: heartWrites)
    libraryRevision += 1
  }

  func liked(_ item: JamSave) -> Bool { heartStore.liked(item) }

  /// Show a save on every copy together. Serialize repeated taps on the same
  /// heart. A refused edit restores the host's value and leaves playback alone.
  func toggle(_ item: JamSave) {
    guard canEditLibrary else { return }
    let previous = liked(item)
    heartStore.dismissFailure(item.key)
    heartStore.set(item.key, liked: !previous)
    guard heartWrites.insert(item.key).inserted else { return }
    Task { [weak self] in
      guard let self else { return }
      var saved = previous
      defer {
        self.heartWrites.remove(item.key)
        if !self.canEditLibrary { self.heartStore.remove(item.key) }
      }
      // A second tap may arrive before the first reaches the host.
      while let desired = self.heartStore.value(for: item.key), desired != saved {
        let success: Void? = await self.editLibrary(onFailure: { _ in
          self.heartStore.refuse(item, saving: desired, library: self.hostLibrary)
        }) { try await $0.like(item, liked: desired) }
        if success == nil {
          if self.ended == nil { self.heartStore.set(item.key, liked: saved) }
          return
        }
        saved = desired
      }
    }
  }

  /// Never replay a guest edit after reconnecting. The host can switch to
  /// view only, remove a guest or end the session while the editor is open.
  func editLibrary<Result: Sendable>(onFailure: ((Error) -> Void)? = nil,
                                     _ edit: (JamAPI) async throws -> Result) async -> Result? {
    guard canEditLibrary, !Task.isCancelled else { return nil }
    let revision = libraryRevision
    do {
      let result = try await edit(api)
      guard ended == nil, !Task.isCancelled else { return nil }
      if libraryRevision == revision { refreshLibrary() }
      return result
    } catch {
      if let failure = error as? JamFailure {
        if failure.code == "library_read_only" {
          confirmed?.allowLibraryEdits = false
          publish()
          playlistPicker = nil
        } else if failure.playlistChanged {
          // A different listener edited the list during a move. Reload
          // their order without retrying the stale request.
          refreshLibrary()
        }
      }
      guard !Task.isCancelled, ended == nil else { return nil }
      if let onFailure, canEditLibrary, (error as? JamFailure)?.terminal != true {
        onFailure(error)
      } else {
        report(error)
      }
      return nil
    }
  }

  /// Finish an action for the same guest and library version that started it.
  /// As in usePlayAll, a failed page can still play the rows on screen. A
  /// queue or playlist addition must instead include the whole selection.
  func loadSelection(_ key: JamListPlayback.Request, fallback: JamSelection? = nil,
                     load: @escaping @MainActor (JamAPI) async throws -> JamSelection,
                     perform: @escaping @MainActor (JamSelection) -> Void) {
    guard connected else { return }
    let revision = libraryRevision
    listPlayback.start(key, load: { [api] in try await load(api) }) { [weak self] result in
      guard let self, self.connected else { return }
      guard self.libraryRevision == revision else {
        self.notice = "The library changed. Try again."
        return
      }
      switch result {
      case .success(let selection): perform(selection)
      case .failure(let failure as JamFailure): self.report(failure)
      case .failure:
        if key.startsPlayback, let fallback {
          self.notice = "Couldn’t load the whole list. Playing the songs loaded so far."
          perform(fallback)
        } else {
          self.notice = "Can’t load the songs. Try again."
        }
      }
    }
  }

  func canEnqueue(_ count: Int) -> Bool {
    guard connected, let queue = live?.queue else { return false }
    return (1...commandTrackLimit).contains(count) && queuedCount(queue) + count <= queueLimit
  }

  private func checkCapacity(_ count: Int) -> Bool {
    guard connected else { return false }
    guard canEnqueue(count) else {
      notice = count > commandTrackLimit ? "Too many songs to queue at once. Add up to \(commandTrackLimit.formatted()) songs at a time."
        : "Not enough room in the queue. Remove some songs and try again."
      return false
    }
    return true
  }

  /// `songs` are the ones the command adds, so they show with their titles right away.
  func send(_ command: SessionCommand, songs: [TrackSummary] = []) {
    if case .enqueue(let tracks, _) = command, !tracks.isEmpty, !checkCapacity(tracks.count) { return }
    guard command.isValid && !command.playHere else { return }
    if connected { trackStore.introduce(songs) }
    switch command {
    case .transfer, .trackEnded, .clearHistory, .setVolume: return
    case .seek: submit(.session(command), ifEntryId: live?.state.current?.id)
    case .moveInQueue(let id, _, let destination):
      // Reordering within one list already shows the result. Keep Undo in the menu without
      // replacing the artist or attaching the new Undo to an older notice.
      if let live, let destination, let row = live.upcoming(id), row.list != destination {
        submit(.session(command), undo: .inline, feedback: "Moved to \(live.heading(destination))",
               detail: summary(row.entry)?.title)
      } else {
        submit(.session(command), undo: .menu)
      }
    case .removeFromQueue(let id):
      submit(.session(command), undo: .inline, feedback: "Removed from queue", detail: summary(live?.upcoming(id)?.entry)?.title)
    case .clearQueue: submit(.session(command), undo: .inline, feedback: "Queue cleared")
    case .enqueue(let tracks, let placement):
      let title = tracks.count == 1 ? trackStore.tracks[JamTrackKey(tracks[0])]?.title : nil
      submit(.session(command), undo: .menu, feedback: placement == .next ? "Playing next" : "Added to queue", detail: title)
    case .playTracks: submit(.session(command), undo: .reset)
    case .continueFrom: submit(.session(command), undo: .reset, ifEntryId: live?.state.current?.id)
    case .undo: submit(.session(command), undo: .reset, feedback: "Undone")
    default: submit(.session(command))
    }
  }

  /// Tapping Undo withdraws its line immediately, as in playback.tsx.
  /// The separate menu command still acknowledges success after the host replies.
  func undoConfirmation() {
    guard confirmationAction == "Undo", let id = undoID else { return }
    submit(.session(.undo(commandId: id)), undo: .reset)
  }

  func volume(_ value: Double, ifOutputId: String? = nil) {
    submit(.volume(min(1, max(0, value))), ifOutputId: ifOutputId ?? live?.outputId)
  }

  func seek(_ value: Double, ifEntryId: String) {
    if live?.state.current?.id == ifEntryId { send(.seek(positionMs: value)) }
  }

  /// A swipe previews a particular transition. A command queued ahead of
  /// it can take longer than the animation, so check again at dispatch.
  /// True once the session here plays the previewed song, which a swipe then lands on.
  @discardableResult
  func skip(_ target: JamSkipEntries.Target, previous: Bool = false) -> Bool {
    guard let current = target.current, previous ? target.previous != nil : target.canAdvance else { return false }
    submit(.session(previous ? .previous(restart: false) : .next), ifEntryId: current, preview: target)
    guard let now = live?.state.current?.id else { return false }
    return now == (previous ? target.previous : target.next)
  }

  func playQueued(_ id: String) {
    guard let row = live?.upcoming(id), row.canPlay(summary(row.entry)) else { return }
    send(.playQueueEntry(entryId: id))
  }

  /// Plays a song that has left the queue: to the front of it, then on to it, as the phone's playNow.
  func replay(_ song: TrackSummary) {
    guard song.playableInJam, checkCapacity(1) else { return }
    trackStore.introduce([song])
    let added = submit(.session(.enqueue(tracks: [.init(track: song)], placement: .next)), undo: .reset)
    submit(.session(.next), needs: added)
  }

  /// Both requests must still target the tapped song, even if another
  /// participant changes the queue between the seek and the resume.
  func playCurrent(_ entry: QueueEntry, restart: Bool) {
    guard let state = live?.state, state.current?.id == entry.id, state.current?.isPlayable == true else { return }
    listPlayback.cancelPlayback()
    if restart { seek(0, ifEntryId: entry.id) }
    if !state.playing { submit(.session(.play()), ifEntryId: entry.id) }
  }

  func move(_ entry: QueueEntry, to list: UpcomingList, index: Int) {
    send(.moveInQueue(entryId: entry.id, toIndex: max(0, index), toList: list))
  }

  /// Home and Queue use the same semantics as runQueuedEntry in the phone.
  /// Play Next moves the entry. Only Add to Queue from a different list
  /// leaves a copy at its original position.
  func queue(_ id: String, placement: EnqueuePlacement) {
    guard let row = live?.upcoming(id), row.canPlay(summary(row.entry)) else { return }
    switch placement {
    case .next:
      if row.canPromote { move(row.entry, to: .manual, index: 0) }
    case .last:
      guard row.canAppend else { return }
      if row.list == .manual {
        move(row.entry, to: .manual, index: row.count - 1)
      } else {
        let entry = row.entry
        let seed = QueueSeed(trackId: entry.trackId, albumId: entry.albumId, durationMs: entry.durationMs, state: entry.state)
        appendFromQueue(seed)
      }
    }
  }

  /// A swipe in Queue shows the new row itself. Keep the current artist
  /// visible and leave the last edit available from the guest's menu.
  func appendFromQueue(_ seed: QueueSeed) {
    let command = SessionCommand.enqueue(tracks: [seed], placement: .last)
    guard command.isValid, checkCapacity(1) else { return }
    submit(.session(command), undo: .menu)
  }

  /// Show the edit now and send it after the ones before it: HTTP requests may otherwise overtake
  /// one another (two skips, a move and its undo). A refused edit comes back off the screen.
  @discardableResult
  private func submit(_ edit: JamEdit, undo: Undo = .keep,
                      feedback: String? = nil, detail: String? = nil, ifOutputId: String? = nil, ifEntryId: String? = nil,
                      preview: JamSkipEntries.Target? = nil, needs: String? = nil) -> String? {
    guard connected else { return nil }
    if case .session(let command) = edit {
      switch command {
      case .playTracks, .continueFrom, .playQueueEntry, .next, .previous, .pause, .play: listPlayback.cancelPlayback()
      default: break
      }
    }
    // A slider moves faster than the network. Send its latest value instead of a backlog.
    if let last = edits.indices.last, !edits[last].sent, edit.replaces(edits[last].command.command),
       edits[last].command.ifEntryId == ifEntryId, edits[last].command.ifOutputId == ifOutputId {
      edits[last].command.command = edit
      edits[last].now = serverNow
      publish()
      return edits[last].id
    }
    let command = JamCommand(commandId: UUID().uuidString, command: edit, ifOutputId: ifOutputId, ifEntryId: ifEntryId)
    let id = command.commandId
    edits.append(JamPending(command: command, now: serverNow, needs: needs))
    publish()
    switch undo {
    case .keep: break
    case .menu, .inline:
      lastEdit = QueueEdit(id: id, inline: undo == .inline)
      confirm(feedback, detail: detail, for: id)
    case .reset:
      if confirmationID != nil { confirm(nil) }
      lastEdit = nil
    }
    let previous = commandTail
    commandTail = Task { [weak self] in
      await previous?.value
      guard let self, self.connected && !Task.isCancelled, let confirmed = self.confirmed,
            let index = self.edits.firstIndex(where: { $0.id == id }) else { return }
      // Another listener may have changed what this was aimed at while it waited.
      let before = JamPrediction(confirmed, pending: self.edits[..<index], participant: self.participant).live
      guard self.edits[index].command.stillApplies(to: before), preview == nil || preview == JamSkipEntries(before).target else {
        return self.settle(id)
      }
      self.edits[index].sent = true
      do {
        let version = try await self.api.command(self.edits[index].command)
        guard !Task.isCancelled && self.ended == nil else { return }
        self.notice = nil
        self.settle(id, version: version)
        if let feedback, undo == .reset, self.lastEdit == nil, self.confirmation == nil { self.confirm(feedback) }
      } catch {
        if self.undoID == id { self.lastEdit = nil }
        if self.confirmationID == id { self.confirm(nil) }
        self.edits.removeAll { $0.needs == id }
        self.settle(id)
        self.report(error)
      }
    }
    return id
  }

  /// The server answered. Its snapshot may still be on the way, or may have come first.
  private func settle(_ id: String, version: Int? = nil) {
    guard let index = edits.firstIndex(where: { $0.id == id }) else { return }
    if let version, version > (confirmed?.version ?? -1) {
      edits[index].version = version
    } else {
      edits.remove(at: index)
      publish()
    }
  }

  private func publish() {
    live = confirmed.map { JamPrediction($0, pending: edits, participant: participant).live }
    if live?.allowLibraryEdits != true { heartStore.dismissFailures() }
    syncCurrentSummary()
  }

  func savedPlaylist(_ playlist: JamPlaylist) {
    confirm("Saved as a playlist", detail: playlist.name, playlistID: playlist.id)
  }

  private func confirm(_ message: String?, detail: String? = nil, for id: String? = nil, playlistID: String? = nil) {
    confirmationDetail = detail
    confirmationPlaylistID = playlistID
    confirmation = message
    confirmationID = id
    dismiss?.cancel()
    guard message != nil else { return }
    dismiss = Task { [weak self] in
      try? await Task.sleep(for: .seconds(5))
      if !Task.isCancelled { self?.confirm(nil) }
    }
  }

  /// Present failures in the sheet that owns the draft, where the guest can retry.
  @discardableResult func rename(_ name: String) async -> String? {
    guard connected else { return "Reconnect to change your name." }
    do {
      try await api.name(name)
      return nil
    } catch let failure as JamFailure where failure.terminal {
      finish(failure)
      return nil
    } catch {
      return (error as? JamFailure)?.errorDescription ?? "Couldn’t reach the host. Try again."
    }
  }

  func leave() async {
    guard ended == nil else { return }
    let connection = api
    finish(JamFailure(code: "left", message: "You left Listen Together."))
    if connection.token != nil {
      try? await connection.leave()
    }
  }

  private func report(_ error: Error) {
    guard ended == nil else { return }
    if let failure = error as? JamFailure {
      if failure.terminal { finish(failure) } else { notice = failure.errorDescription }
    } else {
      notice = "Couldn’t reach the host. Try again."
    }
  }

  private func finish(_ failure: JamFailure) {
    memory.finish(invitation, removed: failure.code == "jam_removed")
    ended = failure
    listPlayback.cancelAll()
    commandTail?.cancel()
    hydration?.cancel()
    pending.removeAll()
    stale.removeAll()
    trackStore.clear()
    discardPressedAlbum()
    lastSimilar = nil
    heartStore.clear()
    heartWrites.removeAll()
    playlistPicker = nil
    trackSheet = nil
    api.token = nil
    edits.removeAll()
    confirmed = nil
    live = nil
    currentSummary = nil
    participant = nil
    notice = nil
    confirm(nil)
    lastEdit = nil
  }
}
