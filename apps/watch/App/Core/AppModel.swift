import Foundation
import Observation
import SwiftUI

/**
 * The app's state and everything a screen does, in one observable object the UI reads from the
 * environment (`@Environment(AppModel.self)`). It owns the signed-in account's clients: the REST
 * client and its response cache, the socket and the session client (the shared playback
 * session), the track store, playback, downloads and the phone link.
 *
 * See `apps/watch/README.md`, "Architecture for UI", for how screens use it.
 */
@MainActor
@Observable
final class AppModel {
  enum Phase: Equatable {
    /// Reading the saved account.
    case launching
    case signedOut
    /// Signed in. Screens may still be offline: see `connection`.
    case ready
  }

  /// Where the app is with the server, for the offline banner.
  enum Connection: Equatable {
    case online
    case connecting
    /// No network, or the server cannot be reached: saved music and cached pages still work.
    case offline
  }

  private(set) var phase: Phase = .launching
  private(set) var account: Account?
  private(set) var user: User?
  /// The server has answered this launch's session hello: until then a session restored from
  /// disk may say "playing" about a device that stopped long ago (see `playingNow`).
  private(set) var sessionConfirmed = false
  /// The remote output lost during this song, including after its grace period expires.
  private(set) var disconnectedOutput: DisconnectedOutput?
  /// The sign-in screen's state.
  var signIn: SignInState = .idle
  /// A short message for a toast; screens clear it once shown.
  var notice: Notice?
  /// The Library's pins, which menus offer Pin or Unpin from (`refreshPinBook()`).
  var pinBook: LibraryPinBook?
  /// Hearts of albums and artists changed on this watch, by "type:id": newer than
  /// what an open page loaded with (songs keep theirs in the track store).
  var likeChanges: [String: Bool] = [:]
  /// A screen to open (a deep link, `SQUIRMY_ROUTE`, a notification); the root navigates and clears it.
  var route: Route? {
    // A screen asked for at launch (a deep link, a complication) wins over opening Now Playing.
    didSet { if route != nil && route != .nowPlaying { mayOpenPlayerAtLaunch = false } }
  }

  let settings = WatchSettings()
  let network = NetworkMonitor()
  let playback = PlaybackService()
  let phone = PhoneLink()
  @ObservationIgnored let downloads: DownloadService

  /// The signed-in account's clients; nil while signed out.
  private(set) var api: APIClient?
  private(set) var cache: ResponseCache?
  private(set) var session: SessionClient?
  private(set) var tracks: TrackStore?
  @ObservationIgnored private(set) var socket: SocketClient?

  @ObservationIgnored private let accounts = AccountStore()
  @ObservationIgnored private var subscriptions: [Cancellable] = []
  @ObservationIgnored private var pairingTask: Task<Void, Never>?
  @ObservationIgnored private var saveTask: Task<Void, Never>?
  private static let stateDisk = DispatchQueue(label: "Squirmy.SessionFiles", qos: .utility)
  @ObservationIgnored private var statusTask: Task<Void, Never>?
  /// The account the phone was last told of ("" signed out), nil before the first status.
  @ObservationIgnored private var toldPhoneSignIn: String?
  @ObservationIgnored private var launchTask: Task<Void, Never>?
  /// The phone's commands being carried out, one after another.
  @ObservationIgnored private var commandTask: Task<Void, Never>?
  @ObservationIgnored private let nowPlaying = NowPlayingPublisher()
  @ObservationIgnored private var mayOpenPlayerAtLaunch = false
  /// The server has not answered for a while: the app says it is offline until the session is
  /// back, rather than flickering with each attempt to reach it (`connection`).
  private(set) var serverLost = false
  @ObservationIgnored private var serverLostTask: Task<Void, Never>?
  @ObservationIgnored private var accountGeneration: UUID?
  @ObservationIgnored private var graceTask: Task<Void, Never>?

  init() {
    downloads = DownloadService(settings: settings, network: network)
    downloads.onChange = { [weak self] in self?.sendPhoneStatus() }
    playback.toggleLike = { [weak self] track in
      Task { await self?.setLiked(.track, track.id, !track.liked) }
    }
    playback.onNoRoute = { [weak self] in
      self?.notice = Notice("Connect headphones to play on your watch.", kind: .info)
    }
    network.onChange { [weak self] path in
      guard let self else { return }
      if path != .offline { self.socket?.reconnectNow() }
    }
    phone.onCommand = { [weak self] command in self?.receive(command) }
    phone.start()
    serveIntents()
    restoreAtOnce()
  }

  /**
   * A saved account starts before the first frame: the root and its cached pages show at once
   * (no launch screen) and the session connects behind them. Reading the account, the token and
   * the saved session is a few small reads, quick enough for the main thread at launch.
   */
  private func restoreAtOnce() {
    #if DEBUG
      guard TestHooks.allowsInstantRestore else { return }
    #endif
    guard let saved = accounts.load() else {
      #if DEBUG
        // The hooks may sign in first: the launch screen stays until they have.
        if TestHooks.signsIn { return }
      #endif
      phase = .signedOut
      return
    }
    let generation = UUID()
    account = saved.account
    accountGeneration = generation
    let folder = Self.stateFolder(of: saved.account)
    let restored = (
      Self.read(SavedSession.self, from: folder.appendingPathComponent("session.json")),
      Self.read([TrackSummary].self, from: folder.appendingPathComponent("tracks.json")) ?? []
    )
    begin(saved.account, token: saved.token, generation: generation, restored: restored)
  }

  /// Restores the saved account, or applies the DEBUG launch hooks. The window calls it as it
  /// appears, and so does anything the system woke the app for without one; it runs once.
  func launch() async {
    let task = launchTask ?? Task { await restore() }
    launchTask = task
    await task.value
  }

  private func restore() async {
    #if DEBUG
      if await TestHooks.apply(to: self) { return }
    #endif
    // Already started as the app was made (`restoreAtOnce`).
    guard account == nil else { return }
    if let saved = accounts.load() {
      await start(saved.account, token: saved.token)
    } else {
      phase = .signedOut
      sendPhoneStatus()
    }
  }

  // MARK: The iPhone

  private func receive(_ command: PhoneCommand) {
    let previous = commandTask
    commandTask = Task { [weak self] in
      await previous?.value
      await self?.carryOut(command)
    }
  }

  private func carryOut(_ command: PhoneCommand) async {
    // The command may be what launched the app: the account comes first.
    await launch()
    let isNew = phone.accept(command)
    guard let account else {
      if isNew { phone.hold(command) }
      let delivery: PhoneLink.Delivery = if case .download = command.action {
        phone.isHeld(command) ? .held : .ignored
      } else { .accepted }
      return phone.recordReceipt(command, delivery)
    }
    // Another account's requests are not for this watch.
    guard account.key == command.accountKey else { return phone.recordReceipt(command, .ignored) }
    if case .signOut = command.action, account.method != .phone { return phone.recordReceipt(command, .ignored) }
    guard isNew else { return phone.acknowledge(command, .accepted) }
    switch command.action {
    case .download(let kind, let id, let title): downloads.request(kind, id, title: title)
    case .removeDownload(let kind, let id): downloads.remove(kind, id)
    // A watch the phone signed in follows the phone signing out.
    case .signOut: signOutLocally()
    }
    phone.recordReceipt(command, .accepted)
  }

  /// Woken in the background for what the iPhone queued: returns once it is taken and acted on.
  func receiveFromPhone() async {
    await launch()
    await phone.delivered()
    await commandTask?.value
    await downloads.listsRead(within: .seconds(10))
    // A moment for the status to reach the phone and the downloads' index the disk.
    try? await Task.sleep(for: .seconds(2))
  }

  // MARK: Connection

  var connection: Connection {
    guard network.isOnline else { return .offline }
    if session?.snapshot.connection == .online { return .online }
    // Retrying a server that stopped answering is still offline; a first try, or one after a
    // short blip, is only connecting.
    return serverLost || session == nil ? .offline : .connecting
  }

  /// The socket's state: a failed attempt that is not followed by the session coming back within
  /// a few seconds marks the server lost, until the session is online again.
  private func socketStatusChanged(_ status: SocketClient.Status) {
    switch status {
    case .waiting:
      guard serverLostTask == nil, !serverLost else { return }
      serverLostTask = Task { [weak self] in
        try? await Task.sleep(for: .seconds(2.5))
        guard !Task.isCancelled, let self else { return }
        self.serverLostTask = nil
        if self.session?.snapshot.connection != .online { self.serverLost = true }
      }
    case .stopped:
      serverLostTask?.cancel()
      serverLostTask = nil
    case .connecting, .connected:
      break
    }
  }

  private func sessionConnectionChanged(_ connection: ConnectionStatus) {
    guard connection == .online else { return }
    serverLostTask?.cancel()
    serverLostTask = nil
    if serverLost { serverLost = false }
  }

  var isOffline: Bool { connection == .offline }

  /// The app came to the foreground: check the connection and carry on downloads.
  func becameActive() {
    socket?.reconnectNow()
    downloads.pump()
    Task { await downloads.sync() }
  }

  func enteredBackground() {
    saveSession()
  }

  // MARK: Signing in

  /// Signs in with a server address, a username and a password. A two-factor account moves `signIn` to `.twoFactor`.
  func signIn(server: String, username: String, password: String) async {
    guard let url = Self.serverURL(server) else {
      signIn = .failed("Enter your server’s address, like music.example.com.")
      return
    }
    signIn = .working("Signing in…")
    let api = APIClient(baseURL: url, token: { nil })
    do {
      let auth = try await api.call(.login(username: username, password: password, device: DeviceIdentity.device()))
      await complete(auth, server: url, method: .password)
    } catch {
      let apiError = error.asAPIError
      if let challenge = apiError.twoFactorChallenge {
        signIn = .twoFactor(challenge: challenge, server: url)
      } else {
        signIn = .failed(apiError.userMessage)
      }
    }
  }

  /// Answers the two-factor step with a code from an authenticator app (or a recovery code).
  func submitTwoFactor(code: String) async {
    guard case .twoFactor(let challenge, let server) = signIn else { return }
    signIn = .working("Checking the code…")
    let api = APIClient(baseURL: server, token: { nil })
    do {
      let auth = try await api.call(.loginTwoFactor(challenge: challenge, code: code.filter { !$0.isWhitespace }, device: DeviceIdentity.device()))
      await complete(auth, server: server, method: .password)
    } catch {
      let apiError = error.asAPIError
      // An expired challenge cannot take another code: start again.
      signIn = apiError.code == "invalid_challenge" || apiError.code == "challenge_expired" ? .failed(apiError.userMessage) : .twoFactorFailed(challenge: challenge, server: server, message: apiError.userMessage)
    }
  }

  /// Shows a pairing code (and its QR) for the server, to approve on the phone or the web, and waits for it.
  func startPairing(server: String) async {
    guard let url = Self.serverURL(server) else {
      signIn = .failed("Enter your server’s address, like music.example.com.")
      return
    }
    await pair(with: url, method: .pairing, approve: nil)
  }

  /// Signs in through the paired iPhone: the phone names its server and approves this watch's pairing code itself.
  func signInWithPhone() async {
    signIn = .working("Asking your iPhone…")
    do {
      let server = try await phone.requestServer()
      await pair(with: server.serverURL, method: .phone) { [phone] code in try await phone.approve(userCode: code) }
    } catch {
      signIn = .failed((error as? LocalizedError)?.errorDescription ?? error.asAPIError.userMessage)
    }
  }

  func cancelSignIn() {
    pairingTask?.cancel()
    pairingTask = nil
    signIn = .idle
  }

  private func pair(with server: URL, method: SignInMethod, approve: (@MainActor (String) async throws -> Void)?) async {
    pairingTask?.cancel()
    signIn = .working("Getting a code…")
    let api = APIClient(baseURL: server, token: { nil })
    let pairing: Pairing
    do {
      pairing = try await api.call(.startPairing(device: DeviceIdentity.device()))
    } catch {
      signIn = .failed(error.asAPIError.userMessage)
      return
    }
    signIn = .pairing(PairingInfo(pairing, server: server, viaPhone: approve != nil))
    if let approve {
      do {
        try await approve(pairing.userCode)
      } catch {
        signIn = .failed((error as? LocalizedError)?.errorDescription ?? error.asAPIError.userMessage)
        return
      }
    }
    pairingTask = Task { [weak self] in
      var interval = Double(max(1, pairing.intervalSeconds))
      let expires = Date().addingTimeInterval(Double(pairing.expiresInSeconds))
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(interval))
        guard !Task.isCancelled, let self else { return }
        if Date() > expires {
          self.signIn = .failed("The code expired. Start again for a new one.")
          return
        }
        do {
          switch try await api.call(.pollPairing(deviceCode: pairing.deviceCode)) {
          case .pending(let next): interval = Double(max(1, next))
          case .slowDown(let next): interval = Double(max(1, next))
          case .approved(let auth):
            await self.complete(auth, server: server, method: method)
            return
          }
        } catch {
          let apiError = error.asAPIError
          if apiError.isRefusal && apiError.status != 401 {
            self.signIn = .failed(apiError.userMessage)
            return
          }
          // Offline for a moment: keep waiting.
        }
      }
    }
  }

  private func complete(_ auth: AuthResponse, server: URL, method: SignInMethod) async {
    let account = Account(serverURL: server, userId: auth.user.id, username: auth.user.username, displayName: auth.user.name, role: auth.user.role, method: method)
    accounts.save(account, token: auth.token)
    OnboardingMemory.server = server.absoluteString
    user = auth.user
    signIn = .idle
    await start(account, token: auth.token)
    Haptics.success()
  }

  /// Signs out of the server, and forgets the account's caches and downloads.
  func signOut() async {
    signOutLocally()
  }

  private func signOutLocally() {
    let signedOutAPI = api
    tearDown(wipe: true)
    accounts.clear()
    phase = .signedOut
    sendPhoneStatus()
    if let signedOutAPI { Task { _ = try? await signedOutAPI.call(.logout) } }
  }

  /// The server no longer accepts the token.
  private func expired() {
    guard phase == .ready else { return }
    tearDown(wipe: false)
    accounts.clear()
    phase = .signedOut
    signIn = .failed("You were signed out. Sign in again.")
    sendPhoneStatus()
  }

  static func serverURL(_ text: String) -> URL? {
    var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return nil }
    if !value.contains("://") { value = "https://" + value }
    while value.hasSuffix("/") { value.removeLast() }
    guard let url = URL(string: value), let scheme = url.scheme, ["http", "https"].contains(scheme), url.host != nil else { return nil }
    return url
  }

  // MARK: Account lifecycle

  private func start(_ account: Account, token: String) async {
    self.account = account
    let generation = UUID()
    accountGeneration = generation
    let folder = stateFolder
    let restored = await withCheckedContinuation { continuation in
      Self.stateDisk.async {
        continuation.resume(returning: (
          Self.read(SavedSession.self, from: folder?.appendingPathComponent("session.json")),
          Self.read([TrackSummary].self, from: folder?.appendingPathComponent("tracks.json")) ?? []
        ))
      }
    }
    guard accountGeneration == generation else { return }
    begin(account, token: token, generation: generation, restored: restored)
  }

  /// Makes the account's clients from what was saved, and connects.
  private func begin(_ account: Account, token: String, generation: UUID, restored: (SavedSession?, [TrackSummary])) {
    let api = APIClient(baseURL: account.serverURL, token: { token }, onUnauthorized: { [weak self] in
      Task { @MainActor in
        guard let self, self.accountGeneration == generation else { return }
        self.expired()
      }
    })
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(account.folderName, isDirectory: true)
    let cache = ResponseCache(api: api, store: ResponseStore(directory: caches.appendingPathComponent("responses", isDirectory: true)))
    let tracks = TrackStore { list in try await api.call(.trackSummaries(list)) }
    tracks.restore(restored.1)
    let socket = SocketClient(baseURL: account.serverURL, token: { token })
    socket.onUnauthorized = { [weak self] in
      guard let self, self.accountGeneration == generation else { return }
      self.expired()
    }
    socket.onStatusChange = { [weak self] status in self?.socketStatusChanged(status) }
    let player = SessionPlayer(
      engine: playback.engine,
      resolvePlayback: { [weak self] entry in
        guard let self else { throw APIError.cancelled }
        return try await self.resolvePlayback(entry)
      },
      baseUrl: account.serverURL, normalization: settings.normalization, canBoost: false, limiter: false, systemVolume: true,
      onLoadError: { [weak self] _, error, willRetry in
        guard let self, !willRetry else { return }
        self.notice = Notice(error.asAPIError.userMessage, kind: .error)
      }
    )
    let session = SessionClient(transport: socket, device: DeviceIdentity.device(), player: player, restore: restored.0)
    session.onEvent = { [weak self] event in self?.onServerEvent(event) }
    self.api = api
    self.cache = cache
    self.tracks = tracks
    self.socket = socket
    self.session = session

    subscriptions.append(socket.on("invalidate") { [weak self] args in
      guard let self, let invalidation = try? args.decode(Invalidation.self) else { return }
      self.tracks?.refreshInvalidated(invalidation.keys)
      Task { await self.cache?.invalidate(invalidation) }
      if invalidation.roots.contains("likes") || invalidation.roots.contains("playlists") { Task { await self.downloads.sync(force: true) } }
    })
    subscriptions.append(socket.on("changes") { [weak self] args in
      guard let self, let changes = try? args.decode(EntityChanges.self) else { return }
      self.tracks?.apply(changes)
      // A heart changed elsewhere (the iPhone) is newer than one changed here earlier.
      self.likeChanges.merge(changes.collectionLikes) { $1 }
      Task { await self.cache?.apply(changes) }
    })
    sessionConfirmed = false
    mayOpenPlayerAtLaunch = route == nil
    subscriptions.append(session.subscribe { [weak self] snapshot in
      guard let self else { return }
      self.sessionConnectionChanged(snapshot.connection)
      self.noteDisconnectedOutput(snapshot)
      if !self.sessionConfirmed, snapshot.connection == .online { self.confirmSession(snapshot) }
      self.scheduleSave()
      self.nowPlaying.update(self)
    })

    playback.attach(client: session, tracks: tracks, baseURL: account.serverURL)
    downloads.attach(account: account, cache: cache, tracks: tracks)
    for command in phone.takeWaiting(accountKey: account.key) {
      if case .download(let kind, let id, let title) = command.action {
        downloads.request(kind, id, title: title)
        phone.acknowledge(command, .accepted)
      }
    }
    session.start()
    socket.start()
    phase = .ready
    nowPlaying.update(self)
    sendPhoneStatus()

    Task { [weak self] in
      guard let self else { return }
      if let user = try? await cache.fetch(.me), self.accountGeneration == generation { self.user = user }
      if let settings = try? await cache.fetch(.settings), self.accountGeneration == generation {
        self.settings.adopt(settings)
        self.session?.setNormalization(self.settings.normalization)
      }
      // Menus offer Pin from the first moment they show.
      if self.accountGeneration == generation { await self.refreshPinBook() }
      // Home opens filled, and has something to show offline even if it was never opened.
      if self.accountGeneration == generation { _ = try? await cache.fetch(.home()) }
      if self.accountGeneration == generation { await self.downloads.sync() }
    }
  }

  /// The wearer has started doing something (a tap, a scroll, a push): the launch's chance to
  /// open Now Playing by itself is gone, so it never covers where they went.
  func userInteracted() {
    mayOpenPlayerAtLaunch = false
  }

  /// Only the first live session may open the player by itself, unless the wearer already navigated.
  private func confirmSession(_ snapshot: SessionClientSnapshot) {
    sessionConfirmed = true
    defer { mayOpenPlayerAtLaunch = false }
    guard mayOpenPlayerAtLaunch, settings.autoOpenNowPlaying, route == nil else { return }
    if snapshot.session.current != nil, snapshot.session.playing, snapshot.away == nil { route = .nowPlaying }
  }

  /**
   * The playing device went away. While the server waits for it (`away`, for its grace period)
   * it is reconnecting; once the server lets it go (the session pauses with no device) or the
   * grace has surely passed, the wearer chooses: Play here or Try again. It is forgotten when it
   * comes back or the song changes.
   */
  private func noteDisconnectedOutput(_ snapshot: SessionClientSnapshot) {
    guard snapshot.connection == .online else { return }
    let entry = snapshot.session.current
    let active = snapshot.session.activeDeviceId
    if let entry, let away = snapshot.away, snapshot.session.playing {
      if let lost = disconnectedOutput, lost.id == away.id, lost.entryId == entry.id { return }
      let lost = DisconnectedOutput(id: away.id, name: away.device?.name ?? "Playback device", kind: away.device?.kind ?? .web, entryId: entry.id)
      disconnectedOutput = lost
      graceTask?.cancel()
      graceTask = Task { [weak self] in
        // The server's grace and a few seconds for its word to arrive.
        try? await Task.sleep(for: .seconds(Self.deviceGrace + 5))
        guard !Task.isCancelled, let self, self.disconnectedOutput?.id == lost.id, self.disconnectedOutput?.entryId == lost.entryId else { return }
        self.disconnectedOutput?.reconnecting = false
      }
    } else if let lost = disconnectedOutput {
      if entry?.id != lost.entryId || (active != nil && snapshot.away == nil) {
        graceTask?.cancel()
        disconnectedOutput = nil
      } else if lost.reconnecting, snapshot.away == nil {
        // The server gave up on it: the session paused with no device.
        disconnectedOutput?.reconnecting = false
      }
    }
  }

  /// How long the server waits for a playing device that went away (`DEVICE_GRACE_MS`).
  static let deviceGrace: Double = 20

  private func tearDown(wipe: Bool) {
    accountGeneration = nil
    RecentResults.shared.signedOut(account, wipe: wipe)
    pairingTask?.cancel()
    saveTask?.cancel()
    saveTask = nil
    for item in subscriptions { item.cancel() }
    subscriptions = []
    session?.dispose()
    socket?.stop()
    playback.detach()
    downloads.detach(wipe: wipe)
    nowPlaying.clear()
    if let cache { Task { await cache.store.clear() } }
    if wipe, let folder = stateFolder { Self.stateDisk.async { try? FileManager.default.removeItem(at: folder) } }
    tracks?.clear()
    api = nil
    cache = nil
    session = nil
    tracks = nil
    socket = nil
    account = nil
    user = nil
    pinBook = nil
    likeChanges = [:]
    sessionConfirmed = false
    graceTask?.cancel()
    disconnectedOutput = nil
    mayOpenPlayerAtLaunch = false
    serverLostTask?.cancel()
    serverLostTask = nil
    serverLost = false
    Task { await ArtworkLoader.shared.clearMemory() }
  }

  /// Signs out on the server and wipes everything on the watch: account, caches, downloads (the DEBUG `SQUIRMY_RESET`).
  func reset() async {
    if let saved = accounts.load() {
      let token = saved.token
      _ = try? await APIClient(baseURL: saved.account.serverURL, token: { token }).call(.logout)
    }
    tearDown(wipe: true)
    accounts.wipe()
    settings.reset()
    phone.reset()
    await ArtworkLoader.shared.clear()
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    try? FileManager.default.removeItem(at: support.appendingPathComponent("Downloads"))
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      Self.stateDisk.async {
        try? FileManager.default.removeItem(at: support.appendingPathComponent("State"))
        continuation.resume()
      }
    }
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    for item in (try? FileManager.default.contentsOfDirectory(at: caches, includingPropertiesForKeys: nil)) ?? [] { try? FileManager.default.removeItem(at: item) }
    phase = .signedOut
  }

  // MARK: Playback plumbing

  /// The stream quality for the network the watch is on now.
  var streamQuality: StreamQuality { network.isCellular ? settings.cellularQuality : settings.streamQuality }

  private func resolvePlayback(_ entry: QueueEntry) async throws -> PlaybackDescriptor {
    if let local = downloads.localFile(trackId: entry.trackId, albumId: entry.albumId) { return local.file.descriptor(fileURL: local.url) }
    guard let api else { throw APIError.signedOut }
    guard network.isOnline else { throw APIError.offline }
    if network.isCellular && !settings.streamOnCellular { throw APIError(status: 0, code: "offline", message: "Streaming on cellular is off.") }
    return try await api.call(.playback(entry.trackId, PlaybackQuery(albumId: entry.albumId, quality: streamQuality, intent: .play)))
  }

  private func onServerEvent(_ event: ServerEvent) {
    switch event {
    case .playbackFailed(let trackId, _):
      let title = tracks?.peek(trackId, nil)?.title
      notice = Notice(title.map { "“\($0)” couldn’t be played." } ?? "A song couldn’t be played.", kind: .error)
    default: break
    }
  }

  /// Saves at most every 2 seconds, and never later: a session that keeps changing is still saved.
  private func scheduleSave() {
    guard saveTask == nil else { return }
    saveTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(2))
      guard !Task.isCancelled, let self else { return }
      self.saveTask = nil
      self.saveSession()
    }
  }

  private func saveSession() {
    guard let session, let tracks, let folder = stateFolder else { return }
    let saved = session.save()
    let summaries = tracks.saved()
    Self.stateDisk.async {
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try? JSONEncoder().encode(saved).write(to: folder.appendingPathComponent("session.json"), options: .atomic)
      try? JSONEncoder().encode(summaries).write(to: folder.appendingPathComponent("tracks.json"), options: .atomic)
    }
  }

  private var stateFolder: URL? { account.map(Self.stateFolder(of:)) }

  private static func stateFolder(of account: Account) -> URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("State", isDirectory: true).appendingPathComponent(account.folderName, isDirectory: true)
  }

  private nonisolated static func read<T: Decodable>(_ type: T.Type, from url: URL?) -> T? {
    guard let url, let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
  }

  // MARK: Phone status

  /**
   * Tells the phone what the watch holds. A change of sign-in goes at once; anything else waits a
   * second, and calls meanwhile join that send (which reads the state as it is then) instead of
   * restarting the wait: download progress right after a sign-in kept pushing it back until the
   * app was closed, so the phone never heard of the sign-in.
   */
  func sendPhoneStatus() {
    let signIn = account?.key ?? ""
    let changed = toldPhoneSignIn != signIn
    if !changed, statusTask != nil { return }
    statusTask?.cancel()
    statusTask = Task { [weak self] in
      if !changed { try? await Task.sleep(for: .seconds(1)) }
      guard !Task.isCancelled, let self else { return }
      self.statusTask = nil
      self.toldPhoneSignIn = self.account?.key ?? ""
      let downloads = self.downloads.index.orderedCollections.compactMap { collection -> [String: Any]? in
        guard let progress = self.downloads.index.progress(of: collection.id) else { return nil }
        return ["kind": collection.kind.rawValue, "id": collection.entityId, "title": collection.title, "done": progress.done, "total": progress.total, "bytes": progress.bytes, "state": progress.state.rawValue]
      }
      self.phone.sendStatus(signedIn: self.account != nil, account: self.account, deviceId: DeviceIdentity.id, downloads: downloads, storageBytes: self.downloads.storageBytes)
    }
  }
}

/// The sign-in screen's state.
enum SignInState: Equatable {
  case idle
  /// A request is on its way; the text says what for.
  case working(String)
  /// The password was right; the account wants a code.
  case twoFactor(challenge: String, server: URL)
  /// The code was wrong; another may be tried.
  case twoFactorFailed(challenge: String, server: URL, message: String)
  /// A code is showing and the watch is waiting for its approval.
  case pairing(PairingInfo)
  case failed(String)
}

/// A pairing code to show: its words, the link the QR holds, and the QR's modules.
struct PairingInfo: Equatable {
  var userCode: String
  /// "Go to music.example.com/pair" without the code.
  var verificationURL: String
  /// The link with the code, which the QR holds.
  var link: String
  var qr: QRMatrix?
  var expiresAt: Date
  var server: URL
  /// The phone is approving it; the watch only waits.
  var viaPhone: Bool

  init(_ pairing: Pairing, server: URL, viaPhone: Bool) {
    userCode = pairing.userCode
    verificationURL = pairing.verificationUrl.components(separatedBy: "?").first ?? pairing.verificationUrl
    link = pairing.verificationLink
    qr = pairing.qrCode.flatMap { QRMatrix(svgDataURL: $0) }
    expiresAt = Date().addingTimeInterval(Double(pairing.expiresInSeconds))
    self.server = server
    self.viaPhone = viaPhone
  }
}

/// A toast's message.
struct Notice: Equatable, Identifiable {
  enum Kind { case info, success, error }
  /// A button on the toast ("Undo"); the toast stays up a little longer for it.
  struct Action {
    var title: String
    var perform: @MainActor () -> Void
  }

  let id = UUID()
  var message: String
  var kind: Kind
  /// The SF Symbol the toast leads with; by default one for the kind.
  var symbol: String?
  var action: Action?
  /// What the message says where one line has no room for it ("Removed" for "Removed from queue").
  var short: String?
  /// A quieter second line where there is room for it (the song removed).
  var detail: String?
  /// What VoiceOver says where the toast's few words leave something out; else the message and detail.
  var spoken: String?

  init(
    _ message: String, kind: Kind = .info, symbol: String? = nil, action: Action? = nil, short: String? = nil, detail: String? = nil,
    spoken: String? = nil
  ) {
    self.message = message
    self.kind = kind
    self.symbol = symbol
    self.action = action
    self.short = short
    self.detail = detail
    self.spoken = spoken
  }

  static func == (lhs: Notice, rhs: Notice) -> Bool { lhs.id == rhs.id }
}
