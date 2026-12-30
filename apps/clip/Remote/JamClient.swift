import Combine
import Foundation
import Security
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// Backing store for sensitive Listen Together credentials (guest tokens and resume URLs).
protocol JamSecretStore: Sendable {
  func read(_ account: String) -> Data?
  @discardableResult func write(_ account: String, _ data: Data) -> Bool
  func delete(_ account: String)
}

/// Device-only Keychain storage, never synced to iCloud Keychain or backups.
struct JamKeychainStore: JamSecretStore {
  let service: String

  init(service: String = "com.isaacthoman.squirmy.clip.jam") {
    self.service = service
  }

  private func base(_ account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
    ]
  }

  func read(_ account: String) -> Data? {
    var query = base(account)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: AnyObject?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
          let data = result as? Data else { return nil }
    return data
  }

  @discardableResult
  func write(_ account: String, _ data: Data) -> Bool {
    let updates: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status = SecItemUpdate(base(account) as CFDictionary, updates as CFDictionary)
    if status == errSecSuccess { return true }
    if status == errSecItemNotFound {
      var query = base(account)
      query[kSecValueData as String] = data
      query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }
    return false
  }

  func delete(_ account: String) {
    SecItemDelete(base(account) as CFDictionary)
  }
}

/// In-memory backing used when tests isolate storage from the host Keychain.
final class JamInMemorySecretStore: JamSecretStore, @unchecked Sendable {
  private let lock = NSLock()
  private var storage: [String: Data] = [:]

  func read(_ account: String) -> Data? {
    lock.lock()
    defer { lock.unlock() }
    return storage[account]
  }

  @discardableResult
  func write(_ account: String, _ data: Data) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    storage[account] = data
    return true
  }

  func delete(_ account: String) {
    lock.lock()
    defer { lock.unlock() }
    storage.removeValue(forKey: account)
  }
}

/// Thread-safe task cancellation registry so `nonisolated deinit` and `finish()`
/// can cancel every background task owned by a `@MainActor` store.
private final class JamTaskBag: @unchecked Sendable {
  private let lock = NSLock()
  private var tasks: [UUID: @Sendable () -> Void] = [:]

  func insert(id: UUID, cancel: @escaping @Sendable () -> Void) {
    lock.lock()
    tasks[id] = cancel
    lock.unlock()
  }

  func remove(_ id: UUID) {
    lock.lock()
    tasks.removeValue(forKey: id)
    lock.unlock()
  }

  func cancelAll() {
    lock.lock()
    let all = Array(tasks.values)
    tasks.removeAll()
    lock.unlock()
    for cancel in all { cancel() }
  }
}

private extension Duration {
  var milliseconds: Double {
    Double(components.seconds) * 1_000 + Double(components.attoseconds) / 1e15
  }
}

/// Keep only a few invitations. A removed guest retains their revoked credential so
/// rescanning the same code can't silently turn them into a different participant.
struct JamMemory {
  private struct Record: Codable, Equatable {
    let url: String
    let token: String
  }

  private let defaults: UserDefaults
  private let secrets: any JamSecretStore
  private let key = "Squirmy.ListenTogether.joins"
  private let latest = "Squirmy.ListenTogether.resume"
  private let trustedKey = "Squirmy.ListenTogether.trusted"

  init(_ defaults: UserDefaults = .standard, secrets: (any JamSecretStore)? = nil) {
    self.defaults = defaults
    if let secrets {
      self.secrets = secrets
    } else if defaults === UserDefaults.standard {
      self.secrets = JamKeychainStore()
    } else {
      self.secrets = JamInMemorySecretStore()
    }
    migrateLegacyIfNeeded()
  }

  private var trusted: [String] { defaults.stringArray(forKey: trustedKey) ?? [] }

  var lastURL: URL? {
    loadLatest().flatMap(URL.init(string:))
  }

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
    loadRecords().first { $0.url == invite.url.absoluteString }?.token
  }

  func remember(_ invite: JamInvitation, token: String) {
    let keyURL = invite.url.absoluteString
    var saved = loadRecords().filter { $0.url != keyURL }
    saved.insert(Record(url: keyURL, token: token), at: 0)
    saveRecords(Array(saved.prefix(8)))
    saveLatest(invite.invocationURL.absoluteString)
  }

  func finish(_ invite: JamInvitation, removed: Bool) {
    if lastURL == invite.invocationURL || lastURL == invite.url {
      secrets.delete(latest)
    }
    if !removed {
      let remaining = loadRecords().filter { $0.url != invite.url.absoluteString }
      if remaining.isEmpty {
        secrets.delete(key)
      } else {
        saveRecords(remaining)
      }
    }
  }

  private func migrateLegacyIfNeeded() {
    let legacyRecords = defaults.array(forKey: key) as? [[String: String]]
    let legacyLatest = defaults.string(forKey: latest)
    guard legacyRecords != nil || legacyLatest != nil else { return }

    if let legacyRecords {
      let parsed = legacyRecords.compactMap { entry -> Record? in
        guard let url = entry["url"], let token = entry["token"] else { return nil }
        return Record(url: url, token: token)
      }
      if parsed.isEmpty || !loadRecords().isEmpty || saveRecords(Array(parsed.prefix(8))) {
        defaults.removeObject(forKey: key)
      }
    }
    if let legacyLatest {
      if legacyLatest.isEmpty || loadLatest() != nil || saveLatest(legacyLatest) {
        defaults.removeObject(forKey: latest)
      }
    }
  }

  private func loadRecords() -> [Record] {
    guard let data = secrets.read(key),
          let decoded = try? JSONDecoder().decode([Record].self, from: data) else { return [] }
    return decoded
  }

  @discardableResult
  private func saveRecords(_ records: [Record]) -> Bool {
    guard let data = try? JSONEncoder().encode(records) else { return false }
    return secrets.write(key, data)
  }

  private func loadLatest() -> String? {
    guard let data = secrets.read(latest) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  @discardableResult
  private func saveLatest(_ value: String) -> Bool {
    secrets.write(latest, Data(value.utf8))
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
  @Published private var failures: [String: (saving: Bool, expiry: Task<Void, Never>, bagID: UUID)] = [:]
  private let taskBag = JamTaskBag()
  let announcements = PassthroughSubject<String, Never>()

  deinit {
    taskBag.cancelAll()
  }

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
    let bagID = UUID()
    let bag = taskBag
    let expiry = Task { [weak self] in
      defer { bag.remove(bagID) }
      do { try await Task.sleep(for: duration, clock: .continuous) } catch { return }
      guard !Task.isCancelled else { return }
      if self?.failures[key]?.bagID == bagID { self?.failures[key] = nil }
    }
    bag.insert(id: bagID) { expiry.cancel() }
    failures[key] = (saving, expiry, bagID)
    announcements.send(item.heartFailure(saving: saving, library: library))
    return expiry
  }

  func dismissFailure(_ key: String) {
    guard let failure = failures[key] else { return }
    failure.expiry.cancel()
    taskBag.remove(failure.bagID)
    failures[key] = nil
  }

  func dismissFailures() {
    guard !failures.isEmpty else { return }
    for failure in failures.values {
      failure.expiry.cancel()
      taskBag.remove(failure.bagID)
    }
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
  private static let unreachableNotice = "Couldn’t reach the host. Try again."

  private struct ClockSync {
    let serverTime: Double
    let monotonic: ContinuousClock.Instant
    /// Only populated when a test calls `accept(_:received:)` with a synthetic non-current `Date`.
    let syntheticWall: Date?
  }

  let invitation: JamInvitation
  /// Tokenless artwork API isolated from `JamClient` observation updates.
  let artworkAPI: JamAPI
  let trackStore = JamTrackStore()
  let heartStore = JamHeartStore()
  private let listPlayback = JamListPlayback()
  private let memory: JamMemory
  private let taskBag = JamTaskBag()
  private let heartSettleDelay: Duration
  private let heartCleanupSleep: @Sendable (Duration) async throws -> Void
  private let leaveTimeout: Duration
  private let hydrationBaseBackoff: Duration
  private let hydrationMaxBackoff: Duration
  private let hydrationRetrySleep: @Sendable (ContinuousClock.Instant, Duration) async throws -> Void
  private(set) var api: JamAPI
  private(set) var participant: String?
  private var commandTail: Task<Void, Never>?
  private var commandTasks: [String: Task<Void, Never>] = [:]
  /// What the host last sent. `live` is this with our own unconfirmed edits on top.
  private var confirmed: JamSnapshot?
  private var edits = [JamPending]()
  private var confirmationID: String?
  private var clockSync: ClockSync?
  private var pollGeneration = 0
  private var activePoll: (id: UUID, cancel: @Sendable () -> Void)?
  private var leaving = false
  private var hydration: Task<Void, Never>?
  private var hydrationRetry: Task<Void, Never>?
  private var hydrationFailures = 0
  private var hydrationBackoffUntil: ContinuousClock.Instant?
  private var failingTracks = Set<JamTrackKey>()
  private var pending = Set<JamTrackKey>()
  private var hydrating = Set<JamTrackKey>()
  private var stale = Set<JamTrackKey>()
  private var heartWrites = Set<String>()
  private var heartTasks: [String: Task<Void, Never>] = [:]
  private var confirmedHearts: [String: Int?] = [:]
  private var heartCleanupTask: Task<Void, Never>?
  private var serverLibraryRevision = 0
  private var anticipatedLibrary: (version: Int, poll: Int, expires: ContinuousClock.Instant)?
  private var libraryReadOnlyAt: (version: Int, libraryVersion: Int?)?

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

  init(
    _ invitation: JamInvitation,
    memory: JamMemory = JamMemory(),
    session: URLSession? = nil,
    heartSettleDelay: Duration = .seconds(1),
    heartCleanupSleep: @escaping @Sendable (Duration) async throws -> Void = { delay in
      try await Task.sleep(for: delay, clock: .continuous)
    },
    leaveTimeout: Duration = .seconds(2.5),
    hydrationBaseBackoff: Duration = .seconds(3),
    hydrationMaxBackoff: Duration = .seconds(30),
    hydrationRetrySleep: @escaping @Sendable (ContinuousClock.Instant, Duration) async throws -> Void = { start, delay in
      try await Task.sleep(until: start + delay, clock: .continuous)
    }
  ) {
    self.invitation = invitation
    self.memory = memory
    self.heartSettleDelay = heartSettleDelay
    self.heartCleanupSleep = heartCleanupSleep
    self.leaveTimeout = leaveTimeout
    self.hydrationBaseBackoff = hydrationBaseBackoff
    self.hydrationMaxBackoff = hydrationMaxBackoff
    self.hydrationRetrySleep = hydrationRetrySleep
    api = JamAPI(invitation, session: session)
    artworkAPI = JamAPI(invitation, session: session)
  }

  deinit {
    taskBag.cancelAll()
  }

  private func trackTask(_ operation: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
    let id = UUID()
    let bag = taskBag
    let task = Task { @MainActor in
      defer { bag.remove(id) }
      await operation()
    }
    bag.insert(id: id) { task.cancel() }
    return task
  }

  var name: String? { live?.members.first { $0.userId == participant }?.name }
  var connected: Bool { live != nil && !disconnected && ended == nil && !leaving }
  var canEditLibrary: Bool { connected && live?.allowLibraryEdits == true }
  var canSuggest: Bool { connected && live?.supportsSimilarSongs == true }
  var hostLibrary: String { "\(live?.hostName ?? "Host")’s Library" }

  func position(at date: Date) -> Double {
    guard let live else { return 0 }
    if let clockSync, let synthetic = clockSync.syntheticWall {
      return positionAt(live.state, clockSync.serverTime + date.timeIntervalSince(synthetic) * 1_000)
    }
    return positionAt(live.state, serverNow + date.timeIntervalSince(Date()) * 1_000)
  }

  func position(at instant: ContinuousClock.Instant) -> Double {
    guard let live else { return 0 }
    return positionAt(live.state, serverTime(at: instant))
  }

  var serverNow: Double {
    serverTime(at: ContinuousClock.now)
  }

  private func serverTime(at instant: ContinuousClock.Instant) -> Double {
    guard let clockSync else { return Date().timeIntervalSince1970 * 1_000 }
    return clockSync.serverTime + clockSync.monotonic.duration(to: instant).milliseconds
  }

  private func runPoll<T: Sendable>(_ operation: @escaping @Sendable () async throws -> T) async throws -> T {
    let id = UUID()
    let bag = taskBag
    let task = Task { try await operation() }
    let cancel: @Sendable () -> Void = { task.cancel() }
    bag.insert(id: id, cancel: cancel)
    activePoll = (id: id, cancel: cancel)
    defer {
      bag.remove(id)
      if activePoll?.id == id { activePoll = nil }
    }
    return try await withTaskCancellationHandler {
      try await task.value
    } onCancel: {
      task.cancel()
    }
  }

  nonisolated static func retryDelay(for error: Error, fallback: TimeInterval, maximum: TimeInterval = 60) -> TimeInterval {
    guard let retryAfter = (error as? JamFailure)?.retryAfter else { return fallback }
    return min(max(retryAfter, fallback), maximum)
  }

  /// The SwiftUI scene owns this task. Waking starts with an immediate snapshot,
  /// then waits on the known version. A failed connection never replays edits.
  func follow() async {
    var wait = false
    var retry = 1
    while !Task.isCancelled && ended == nil && !leaving {
      do {
        let currentPoll = pollGeneration + 1
        pollGeneration = currentPoll
        let started = ContinuousClock.now
        let update: JamSnapshot
        if api.token == nil {
          let requestAPI = api
          let resumeToken = memory.token(for: invitation)
          let joined = try await runPoll { try await requestAPI.join(resume: resumeToken) }
          guard ended == nil, !leaving, !Task.isCancelled else { return }
          api.token = joined.guestToken
          participant = joined.participantId
          memory.remember(invitation, token: joined.guestToken)
          update = joined.snapshot
        } else {
          let requestAPI = api
          let afterVersion = wait ? confirmed?.version : nil
          let queueVersion = confirmed?.queueVersion
          let libraryVersion = confirmed?.libraryVersion
          update = try await runPoll {
            try await requestAPI.snapshot(after: afterVersion, queueVersion: queueVersion, libraryVersion: libraryVersion)
          }
        }
        guard !Task.isCancelled && ended == nil && !leaving else { return }
        let arrived = ContinuousClock.now
        let halfRTTMs = wait ? 0 : min(max(0, started.duration(to: arrived).milliseconds) / 2, 2_000)
        try accept(update, received: Date(), monotonic: arrived, halfRTTMs: halfRTTMs, fromPoll: currentPoll, liveClock: true)
        if notice == Self.unreachableNotice { notice = nil }
        let wasDisconnected = disconnected
        if disconnected { disconnected = false }
        if !wait || wasDisconnected {
          resetHydrationBackoff()
          if !pending.isEmpty { scheduleHydration() }
        }
        retry = 1
        wait = true
      } catch {
        if Task.isCancelled || ended != nil || leaving { return }
        if let failure = error as? JamFailure, failure.terminal {
          finish(failure)
          return
        }
        if !disconnected {
          listPlayback.cancelAll()
          anticipatedLibrary = nil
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
        try? await Task.sleep(for: .seconds(Self.retryDelay(for: error, fallback: Double(retry))), clock: .continuous)
        retry = min(retry * 2, 10)
      }
    }
  }

  func accept(_ update: JamSnapshot, received: Date) throws {
    let synthetic = abs(received.timeIntervalSinceNow) > 5
    try accept(update, received: received, monotonic: ContinuousClock.now, halfRTTMs: 0, fromPoll: nil, liveClock: !synthetic)
  }

  private func accept(
    _ update: JamSnapshot,
    received: Date,
    monotonic: ContinuousClock.Instant,
    halfRTTMs: Double,
    fromPoll: Int?,
    liveClock: Bool
  ) throws {
    guard update.version >= (confirmed?.version ?? -1),
          (update.libraryVersion ?? -1) >= (confirmed?.libraryVersion ?? -1) else { return }
    var complete = update
    if complete.queue == nil {
      guard let confirmed, confirmed.queueVersion == update.queueVersion else { throw URLError(.cannotParseResponse) }
      complete.queue = confirmed.queue
    }
    clockSync = ClockSync(
      serverTime: update.serverTime + halfRTTMs,
      monotonic: monotonic,
      syntheticWall: liveClock ? nil : received
    )

    // Guard against a pre-change in-flight poll flipping allowLibraryEdits back to true
    // after editLibrary already observed library_read_only.
    if let floor = libraryReadOnlyAt {
      if complete.allowLibraryEdits == false {
        libraryReadOnlyAt = nil
      } else if complete.allowLibraryEdits == true {
        let isNewer: Bool
        if let floorLib = floor.libraryVersion {
          isNewer = (complete.libraryVersion ?? -1) > floorLib
        } else {
          isNewer = complete.version > floor.version
        }
        if isNewer {
          libraryReadOnlyAt = nil
        } else {
          complete.allowLibraryEdits = false
        }
      }
    }

    // Expire any local library anticipation once time elapses or a strictly newer poll shows no bump.
    if let anticipated = anticipatedLibrary {
      if monotonic >= anticipated.expires {
        anticipatedLibrary = nil
      } else if let fromPoll, fromPoll > anticipated.poll,
                let lib = complete.libraryVersion, lib < anticipated.version {
        anticipatedLibrary = nil
      }
    }

    // An idle long poll still calibrates time. Avoid rebuilding the browser,
    // the player's hosted controls and every native list for a clock tick.
    if edits.isEmpty, var previous = confirmed {
      previous.serverTime = complete.serverTime
      if previous == complete { return }
    }

    let previousConfirmed = confirmed
    if trackStore.count > 2_500, update.queueVersion != previousConfirmed?.queueVersion, let queue = complete.queue {
      let entries = UpcomingList.allCases.flatMap { $0.entries(in: queue) } + queue.history + queue.playedInCycle
      var keep = Set(entries.map(JamTrackKey.init))
      if let current = complete.state.current { keep.insert(JamTrackKey(current)) }
      trackStore.prune(keeping: keep)
    }

    if let previousConfirmed {
      let libraryVersionChanged = complete.libraryVersion != previousConfirmed.libraryVersion
      let permissionsChanged = complete.allowLibraryEdits != previousConfirmed.allowLibraryEdits
      if libraryVersionChanged || permissionsChanged {
        let anticipatedHit: Bool
        if !permissionsChanged,
           let anticipated = anticipatedLibrary,
           monotonic < anticipated.expires,
           let nextLib = complete.libraryVersion,
           nextLib <= anticipated.version {
          anticipatedHit = true
          if nextLib >= anticipated.version { anticipatedLibrary = nil }
        } else {
          anticipatedHit = false
          anticipatedLibrary = nil
        }
        if !anticipatedHit {
          serverLibraryRevision += 1
          refreshLibrary(
            serverVersion: complete.libraryVersion,
            permissionsChanged: permissionsChanged,
            allowEdits: complete.allowLibraryEdits == true
          )
        }
      }
    }

    api.supportsLibraryFilters = complete.supportsLibraryFilters == true
    confirmed = complete
    // They run in order, so the latest one the host has includes the ones before it.
    if let applied = edits.lastIndex(where: { $0.id == complete.appliedCommandId }) { edits.removeFirst(applied + 1) }
    edits.removeAll { $0.version.map { $0 <= complete.version } ?? false }
    publish()
    if complete.allowLibraryEdits != true, playlistPicker != nil { playlistPicker = nil }

    if let previousConfirmed { refreshPreparedEntries(from: previousConfirmed, to: complete) }
  }

  /// A prepared song can gain an album and artwork, even while it is still an
  /// autoplay suggestion. State-only polls reuse the queue, so check just the current entry.
  private func refreshPreparedEntries(from previous: JamSnapshot, to next: JamSnapshot) {
    let queueChanged = previous.queueVersion != next.queueVersion
    var preparing = Set<String>()
    if let current = previous.state.current, current.state == .preparing { preparing.insert(current.id) }
    if queueChanged, let queue = previous.queue {
      for list in UpcomingList.allCases {
        for entry in list.entries(in: queue) where entry.state == .preparing { preparing.insert(entry.id) }
      }
    }
    guard !preparing.isEmpty else { return }

    func refresh(_ entry: QueueEntry) {
      guard entry.state == .ready, preparing.contains(entry.id) else { return }
      let key = JamTrackKey(entry)
      if trackStore.contains(key) { stale.insert(key) }
      request(entry, refresh: true)
    }
    if let current = next.state.current { refresh(current) }
    if queueChanged, let queue = next.queue {
      for list in UpcomingList.allCases {
        for entry in list.entries(in: queue) { refresh(entry) }
      }
    }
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
    guard api.token != nil else { return }
    // A list can report its visible range again while the first batch is on the wire.
    // A preparing-to-ready transition still needs a fresh read after that batch.
    if !refresh && (hydrating.contains(key) || (trackStore.contains(key) && !stale.contains(key))) { return }
    pending.insert(key)
    if let until = hydrationBackoffUntil, ContinuousClock.now < until {
      if !refresh && failingTracks.contains(key) { return }
      resetHydrationBackoff()
    }
    if connected { scheduleHydration() }
  }

  private func scheduleHydration() {
    guard hydration == nil else { return }
    hydration = trackTask { [weak self] in
      defer { self?.hydration = nil }
      try? await Task.sleep(for: .milliseconds(20), clock: .continuous)
      while !Task.isCancelled {
        let next: (api: JamAPI, batch: [JamTrackKey], revision: Int)? = {
          guard let self, self.ended == nil, !self.pending.isEmpty else { return nil }
          let batch = Array(self.pending.prefix(500))
          self.pending.subtract(batch)
          self.hydrating = Set(batch)
          return (self.api, batch, self.libraryRevision)
        }()
        guard let next else { return }
        defer { self?.hydrating.removeAll() }
        do {
          let answer = try await next.api.summaries(next.batch)
          try Task.checkCancellation()
          guard let self else { return }
          if !self.applySummaries(answer, for: next.batch, revision: next.revision) {
            guard self.ended == nil else { return }
            self.pending.formUnion(next.batch)
          } else {
            self.resetHydrationBackoff()
          }
        } catch {
          guard let self, !Task.isCancelled && self.ended == nil else { return }
          if let failure = error as? JamFailure, failure.terminal {
            self.finish(failure)
            return
          }
          self.pending.formUnion(next.batch)
          self.failingTracks.formUnion(next.batch)
          self.hydrationFailures += 1
          let backoff = self.nextHydrationBackoff()
          let delay: Duration = if let retryAfter = (error as? JamFailure)?.retryAfter {
            max(backoff, .seconds(min(retryAfter, 60)))
          } else {
            backoff
          }
          let start = ContinuousClock.now
          self.hydrationBackoffUntil = start + delay
          self.scheduleHydrationRetry(from: start, delay: delay)
          return
        }
      }
    }
  }

  private func nextHydrationBackoff() -> Duration {
    let shift = min(max(0, hydrationFailures - 1), 10)
    return min(hydrationBaseBackoff * (1 << shift), hydrationMaxBackoff)
  }

  private func scheduleHydrationRetry(from start: ContinuousClock.Instant, delay: Duration) {
    hydrationRetry?.cancel()
    let sleep = hydrationRetrySleep
    hydrationRetry = trackTask { [weak self] in
      do {
        try await sleep(start, delay)
      } catch {
        return
      }
      guard let self, !Task.isCancelled else { return }
      self.hydrationRetry = nil
      self.hydrationBackoffUntil = nil
      if self.connected && !self.pending.isEmpty { self.scheduleHydration() }
    }
  }

  private func resetHydrationBackoff() {
    hydrationRetry?.cancel()
    hydrationRetry = nil
    hydrationFailures = 0
    hydrationBackoffUntil = nil
    failingTracks.removeAll()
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
    return applySummaries(answer, for: batch, revision: revision)
  }

  private func applySummaries(_ answer: TrackSummariesResponse, for batch: [JamTrackKey], revision: Int) -> Bool {
    guard revision == libraryRevision, ended == nil else { return false }
    var updates = [JamTrackKey: TrackSummary]()
    var unmatchedIndices = Array(batch.indices)
    var matchedTracks = Set<Int>()
    let countsMatch = answer.requestedIds.count == answer.tracks.count

    func claimExact(id: String, albumId: String?) -> JamTrackKey? {
      guard let pos = unmatchedIndices.firstIndex(where: { batch[$0].id == id && batch[$0].albumId == albumId }) else {
        return nil
      }
      return batch[unmatchedIndices.remove(at: pos)]
    }

    func claimByID(_ id: String) -> JamTrackKey? {
      guard let pos = unmatchedIndices.firstIndex(where: { batch[$0].id == id }) else { return nil }
      return batch[unmatchedIndices.remove(at: pos)]
    }

    // Pass 1: exact (id, albumId) match when direct (and aligned with requestedIds if counts match).
    for (index, summary) in answer.tracks.enumerated() {
      if countsMatch && answer.requestedIds[index] != summary.id { continue }
      if let key = claimExact(id: summary.id, albumId: summary.album?.id) {
        updates[key] = summary
        matchedTracks.insert(index)
      }
    }
    // Pass 2: direct track ID match (for entries with nil or differing albumId).
    for (index, summary) in answer.tracks.enumerated() where !matchedTracks.contains(index) {
      if countsMatch && answer.requestedIds[index] != summary.id { continue }
      if let key = claimByID(summary.id) {
        updates[key] = summary
        matchedTracks.insert(index)
      }
    }
    // Pass 3: match any remaining tracks directly by summary.id before considering aliases.
    for (index, summary) in answer.tracks.enumerated() where !matchedTracks.contains(index) {
      if let key = claimExact(id: summary.id, albumId: summary.album?.id) ?? claimByID(summary.id) {
        updates[key] = summary
        matchedTracks.insert(index)
      }
    }
    // Pass 4: only map redirected/merged aliases via requestedIds when counts match.
    if countsMatch {
      for (index, summary) in answer.tracks.enumerated() where !matchedTracks.contains(index) {
        let requested = answer.requestedIds[index]
        if let key = claimExact(id: requested, albumId: summary.album?.id) ?? claimByID(requested) {
          updates[key] = summary
          matchedTracks.insert(index)
        }
      }
    }

    for item in batch where updates[item] == nil {
      updates[item] = TrackSummary(id: item.id, title: "Song Unavailable", artistCredit: "", availability: .none)
    }
    stale.subtract(batch)
    trackStore.merge(updates)
    syncCurrentSummary()
    return true
  }


  /// Start the guest read on touch-down, before the cell decides between
  /// a tap and a scroll. Only the next matching open can consume it.
  func prefetchAlbum(_ id: String) {
    guard connected, pressedAlbum?.id != id else { return }
    discardPressedAlbum()
    let requestID = UUID()
    let bag = taskBag
    let request = Task { @MainActor [api] () -> AlbumDetail? in
      defer { bag.remove(requestID) }
      return try? await api.album(id, wait: false)
    }
    bag.insert(id: requestID) { request.cancel() }
    let expiry = trackTask { [weak self] in
      try? await Task.sleep(for: .seconds(2), clock: .continuous)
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

  private func refreshLibrary(
    serverVersion: Int? = nil,
    permissionsChanged: Bool = false,
    allowEdits: Bool? = nil
  ) {
    nextLibraryRead = .now.advanced(by: .milliseconds(120))
    discardPressedAlbum()
    lastSimilar = nil
    stale = Set(trackStore.keys)
    let editsAllowed = allowEdits ?? canEditLibrary
    if permissionsChanged || !editsAllowed {
      confirmedHearts.removeAll()
      heartCleanupTask?.cancel()
      heartCleanupTask = nil
      heartStore.retain(keys: editsAllowed ? heartWrites : [])
    } else if let serverVersion {
      for (key, version) in confirmedHearts where !heartWrites.contains(key) {
        if version == nil || serverVersion > version! {
          confirmedHearts.removeValue(forKey: key)
        }
      }
      if confirmedHearts.isEmpty {
        heartCleanupTask?.cancel()
        heartCleanupTask = nil
      }
      heartStore.retain(keys: heartWrites.union(confirmedHearts.keys))
    } else {
      // Local edit: preserve recently confirmed heart overrides so rapid multi-heart taps
      // don't visually revert earlier taps before debounced view reloads finish.
      heartStore.retain(keys: heartWrites.union(confirmedHearts.keys))
      if !confirmedHearts.isEmpty { scheduleHeartCleanup() }
    }
    libraryRevision += 1
  }

  private func scheduleHeartCleanup() {
    heartCleanupTask?.cancel()
    guard !confirmedHearts.isEmpty else {
      heartCleanupTask = nil
      return
    }
    let delay = heartSettleDelay
    let sleep = heartCleanupSleep
    heartCleanupTask = trackTask { [weak self] in
      do {
        try await sleep(delay)
      } catch {
        return
      }
      guard let self, !Task.isCancelled else { return }
      self.heartCleanupTask = nil
      let settled = Set(self.confirmedHearts.keys).subtracting(self.heartWrites)
      guard !settled.isEmpty else { return }
      for key in settled { self.confirmedHearts.removeValue(forKey: key) }
      self.heartStore.retain(keys: self.heartWrites.union(self.confirmedHearts.keys))
    }
  }

  func liked(_ item: JamSave) -> Bool { heartStore.liked(item) }

  /// Show a save on every copy together. Serialize repeated taps on the same
  /// heart. A refused edit restores the host's value and leaves playback alone.
  func toggle(_ item: JamSave) {
    guard canEditLibrary else { return }
    let previous = liked(item)
    let hadOverride = heartStore.value(for: item.key) != nil
    heartStore.dismissFailure(item.key)
    confirmedHearts.removeValue(forKey: item.key)
    heartStore.set(item.key, liked: !previous)
    guard heartWrites.insert(item.key).inserted else { return }
    let key = item.key
    heartTasks[key] = trackTask { [weak self] in
      var saved = previous
      var succeeded = false
      defer {
        if let self {
          self.heartTasks.removeValue(forKey: key)
          self.heartWrites.remove(key)
          if !self.canEditLibrary || self.ended != nil {
            self.confirmedHearts.removeValue(forKey: key)
            self.heartStore.remove(key)
          } else if succeeded || hadOverride {
            let settledVersion = self.anticipatedLibrary?.version ?? self.confirmed?.libraryVersion
            self.confirmedHearts[key] = settledVersion
            self.scheduleHeartCleanup()
          } else {
            self.heartStore.remove(key)
          }
        }
      }
      // A second tap may arrive before the first reaches the host.
      while !Task.isCancelled {
        let step: (desired: Bool, api: JamAPI, startServerRevision: Int)? = {
          guard let self,
                let desired = self.heartStore.value(for: key), desired != saved,
                let prepared = self.prepareLibraryEdit() else { return nil }
          return (desired, prepared.api, prepared.startServerRevision)
        }()
        guard let step else { return }
        do {
          try await step.api.like(item, liked: step.desired)
          guard let self, !Task.isCancelled, self.ended == nil else { return }
          self.completeLibraryEdit(startServerRevision: step.startServerRevision)
          saved = step.desired
          succeeded = true
        } catch {
          guard let self else { return }
          self.failLibraryEdit(error) { _ in
            self.heartStore.refuse(item, saving: step.desired, library: self.hostLibrary)
          }
          if self.ended == nil && self.canEditLibrary && (succeeded || hadOverride) {
            self.heartStore.set(key, liked: saved)
          }
          return
        }
      }
    }
  }

  private func prepareLibraryEdit() -> (api: JamAPI, startServerRevision: Int)? {
    guard canEditLibrary, !Task.isCancelled else { return nil }
    return (api, serverLibraryRevision)
  }

  private func completeLibraryEdit(startServerRevision: Int) {
    guard ended == nil, !Task.isCancelled else { return }
    if serverLibraryRevision == startServerRevision {
      if let currentLib = confirmed?.libraryVersion {
        let nextVersion = max(anticipatedLibrary?.version ?? currentLib, currentLib) + 1
        anticipatedLibrary = (version: nextVersion, poll: pollGeneration, expires: ContinuousClock.now + .seconds(5))
      }
      refreshLibrary()
    }
  }

  private func failLibraryEdit(_ error: Error, onFailure: ((Error) -> Void)?) {
    if let failure = error as? JamFailure {
      if failure.code == "library_read_only" {
        if let confirmed {
          libraryReadOnlyAt = (version: confirmed.version, libraryVersion: confirmed.libraryVersion)
        }
        confirmed?.allowLibraryEdits = false
        anticipatedLibrary = nil
        confirmedHearts.removeAll()
        heartCleanupTask?.cancel()
        heartCleanupTask = nil
        heartStore.clear()
        publish()
        if playlistPicker != nil { playlistPicker = nil }
      } else if failure.playlistChanged {
        // A different listener edited the list during a move. Reload
        // their order without retrying the stale request.
        anticipatedLibrary = nil
        refreshLibrary()
      }
    }
    guard !Task.isCancelled, ended == nil else { return }
    if let onFailure, canEditLibrary, (error as? JamFailure)?.terminal != true {
      onFailure(error)
    } else {
      report(error)
    }
  }

  /// Never replay a guest edit after reconnecting. The host can switch to
  /// view only, remove a guest or end the session while the editor is open.
  func editLibrary<Result: Sendable>(onFailure: ((Error) -> Void)? = nil,
                                     _ edit: (JamAPI) async throws -> Result) async -> Result? {
    guard let prepared = prepareLibraryEdit() else { return nil }
    do {
      let result = try await edit(prepared.api)
      guard ended == nil, !Task.isCancelled else { return nil }
      completeLibraryEdit(startServerRevision: prepared.startServerRevision)
      return result
    } catch {
      failLibraryEdit(error, onFailure: onFailure)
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

  /// Keep the preview from finger-up through landing and command dispatch.
  /// Return nil to slide back if the queue changed, or whether the preview is already playing.
  @discardableResult
  func skip(_ target: JamSkipEntries.Target, previous: Bool = false) -> Bool? {
    guard connected, let snapshot = live, JamSkipEntries(snapshot).target == target,
          let current = target.current, previous ? target.previous != nil : target.canAdvance else { return nil }
    submit(.session(previous ? .previous(restart: false) : .next), ifEntryId: current, preview: target)
    guard let now = live?.state.current?.id else { return false }
    return now == (previous ? target.previous : target.next)
  }

  func playQueued(_ id: String) {
    guard let row = live?.upcoming(id), row.canPlay(summary(row.entry)) else { return }
    send(.playQueueEntry(entryId: id))
  }

  /// Plays a song that has left the queue: insert it at the front, then jump directly to
  /// that entry so a concurrent `.next` enqueue from another guest cannot steal playback.
  func replay(_ song: TrackSummary) {
    guard connected, song.playableInJam else { return }
    guard live?.deviceName != nil else {
      notice = JamFailure(code: "device_unavailable", message: "").errorDescription
      return
    }
    guard checkCapacity(1) else { return }
    trackStore.introduce([song])
    guard let added = submit(.session(.enqueue(tracks: [.init(track: song)], placement: .next)), undo: .reset) else { return }
    let entryId = "\(participant.map { JamPrediction.scoped(added, participant: $0) } ?? added).0"
    submit(.session(.playQueueEntry(entryId: entryId)), needs: added)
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
      if lastEdit != nil { lastEdit = nil }
    }
    let previous = commandTail
    let task = trackTask { [weak self] in
      defer {
        self?.commandTasks.removeValue(forKey: id)
        if self?.commandTasks.isEmpty == true { self?.commandTail = nil }
      }
      await previous?.value
      guard !Task.isCancelled else { return }
      let prepared: (api: JamAPI, command: JamCommand)? = {
        guard let self, self.connected, let confirmed = self.confirmed,
              let index = self.edits.firstIndex(where: { $0.id == id }) else { return nil }
        // Another listener may have changed what this was aimed at while it waited.
        let before = JamPrediction(confirmed, pending: self.edits[..<index], participant: self.participant).live
        guard self.edits[index].command.stillApplies(to: before), preview == nil || preview == JamSkipEntries(before).target else {
          self.settle(id)
          return nil
        }
        self.edits[index].sent = true
        return (self.api, self.edits[index].command)
      }()
      guard let prepared else { return }
      do {
        let version = try await prepared.api.command(prepared.command)
        guard let self, !Task.isCancelled && self.ended == nil else { return }
        if self.notice != nil { self.notice = nil }
        self.settle(id, version: version)
        if let feedback, undo == .reset, self.lastEdit == nil, self.confirmation == nil { self.confirm(feedback) }
      } catch {
        guard let self, !Task.isCancelled && self.ended == nil else { return }
        if self.undoID == id { self.lastEdit = nil }
        if self.confirmationID == id { self.confirm(nil) }
        self.edits.removeAll { $0.needs == id }
        self.settle(id)
        self.report(error)
      }
    }
    commandTasks[id] = task
    commandTail = task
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
    let next = confirmed.map { JamPrediction($0, pending: edits, participant: participant).live }
    if var previous = live, let candidate = next {
      previous.serverTime = candidate.serverTime
      if previous != candidate { live = candidate }
    } else if live != next {
      live = next
    }
    if live?.allowLibraryEdits != true { heartStore.dismissFailures() }
    syncCurrentSummary()
  }

  func savedPlaylist(_ playlist: JamPlaylist) {
    confirm("Saved as a playlist", detail: playlist.name, playlistID: playlist.id)
  }

  private func confirm(_ message: String?, detail: String? = nil, for id: String? = nil, playlistID: String? = nil) {
    confirmationDetail = detail
    confirmationPlaylistID = playlistID
    if confirmation != message { confirmation = message }
    confirmationID = id
    dismiss?.cancel()
    dismiss = nil
    guard message != nil else { return }
    dismiss = trackTask { [weak self] in
      try? await Task.sleep(for: .seconds(5), clock: .continuous)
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
      return (error as? JamFailure)?.errorDescription ?? Self.unreachableNotice
    }
  }

  func leave() async {
    guard ended == nil, !leaving else { return }
    leaving = true
    activePoll?.cancel()
    activePoll = nil
    let connection = api
    if connection.token != nil {
      let timeout = leaveTimeout
      await withTaskGroup(of: Void.self) { group in
        group.addTask { _ = try? await connection.leave() }
        group.addTask { try? await Task.sleep(for: timeout, clock: .continuous) }
        _ = await group.next()
        group.cancelAll()
      }
    }
    leaving = false
    if ended == nil {
      finish(JamFailure(code: "left", message: "You left Listen Together."))
    }
  }

  private func report(_ error: Error) {
    guard ended == nil else { return }
    if let failure = error as? JamFailure {
      if failure.terminal { finish(failure) } else { notice = failure.errorDescription }
    } else {
      notice = Self.unreachableNotice
    }
  }

  /// Dismissing the remote keeps the guest's invitation available for rejoining.
  func dismantleRemote() {
    // The completion handlers can hold this client alive and send to the old
    // room even after its view and polling task are gone.
    listPlayback.cancelAll()
    if playlistPicker != nil { playlistPicker = nil }
    if trackSheet != nil { trackSheet = nil }
    if notice != nil { notice = nil }
    heartStore.clear()
    trackStore.clear()
  }

  private func finish(_ failure: JamFailure) {
    memory.finish(invitation, removed: failure.code == "jam_removed")
    ended = failure
    leaving = false
    dismantleRemote()
    activePoll?.cancel()
    activePoll = nil
    for task in commandTasks.values { task.cancel() }
    commandTasks.removeAll()
    commandTail?.cancel()
    commandTail = nil
    hydration?.cancel()
    hydration = nil
    resetHydrationBackoff()
    for task in heartTasks.values { task.cancel() }
    heartTasks.removeAll()
    heartCleanupTask?.cancel()
    heartCleanupTask = nil
    confirmedHearts.removeAll()
    anticipatedLibrary = nil
    libraryReadOnlyAt = nil
    pending.removeAll()
    stale.removeAll()
    discardPressedAlbum()
    lastSimilar = nil
    heartWrites.removeAll()
    taskBag.cancelAll()
    api.token = nil
    edits.removeAll()
    confirmed = nil
    if live != nil { live = nil }
    if currentSummary != nil { currentSummary = nil }
    participant = nil
    confirm(nil)
    if lastEdit != nil { lastEdit = nil }
  }
}
