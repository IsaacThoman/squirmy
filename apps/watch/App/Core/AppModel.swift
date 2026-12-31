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

  private(set) var phase: Phase = .launching
  private(set) var account: Account?
  private(set) var user: User?
  /// The server has answered this launch's session hello: until then a session restored from
  /// disk may say "playing" about a device that stopped long ago (see `playingNow`).
  private(set) var sessionConfirmed = false
  private(set) var playsHere = false
  private(set) var outputIsAway = false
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
  @ObservationIgnored private var signInAttempt = 0
  @ObservationIgnored private var accountStartTask: Task<Void, Never>?
  @ObservationIgnored private var saveTask: Task<Void, Never>?
  @ObservationIgnored private var writeTask: Task<Void, Never>?
  @ObservationIgnored private var sessionGeneration = 0
  @ObservationIgnored private var savedSessionGeneration = 0
  @ObservationIgnored private var savedTrackRevision = 0
  @ObservationIgnored private var lastSavedSession: SavedSession?
  @ObservationIgnored private var trackChanges: Task<Void, Never>?
  @ObservationIgnored private var syncTask: Task<Void, Never>?
  @ObservationIgnored private var startupTask: Task<Void, Never>?
  @ObservationIgnored private var needsForcedSync = false
  @ObservationIgnored var likeAttempts: [String: UUID] = [:]
  private static let stateDisk = DispatchQueue(label: "Squirmy.SessionFiles", qos: .utility)
  @ObservationIgnored private var statusTask: Task<Void, Never>?
  /// The account the phone was last told of ("" signed out), nil before the first status.
  @ObservationIgnored private var toldPhoneSignIn: String?
  @ObservationIgnored private var launchTask: Task<Void, Never>?
  /// The phone's commands being carried out, one after another.
  @ObservationIgnored private var commandTask: Task<Void, Never>?
  @ObservationIgnored private var heldRetry: Task<Void, Never>?
  @ObservationIgnored private let nowPlaying = NowPlayingPublisher()
  @ObservationIgnored private var mayOpenPlayerAtLaunch = false
  /// The server has not answered for a while: the app says it is offline until the session is
  /// back, rather than flickering with each attempt to reach it (`connection`).
  private(set) var serverLost = false
  @ObservationIgnored private var serverLostTask: Task<Void, Never>?
  @ObservationIgnored private(set) var accountGeneration = 0
  @ObservationIgnored private var graceTask: Task<Void, Never>?
  @ObservationIgnored private var lockedAtLaunch = false

  init() {
    downloads = DownloadService(settings: settings, network: network)
    downloads.isOffline = { [weak self] in self?.isOffline ?? false }
    downloads.onChange = { [weak self] in self?.sendPhoneStatus() }
    downloads.onFilesChanged = { [weak self] ids in
      guard let self, let session = self.session else { return }
      session.invalidateDescriptors(forTrackIds: ids)
      if let id = session.currentTrackId, ids.contains(id) { self.nowPlaying.update(self) }
    }
    playback.engine.allowsCellular = { [weak self] in self?.settings.streamOnCellular ?? true }
    playback.toggleLike = { [weak self] track in
      Task { await self?.setLiked(.track, track.id, !track.liked) }
    }
    playback.onNoRoute = { [weak self] in
      self?.notice = Notice("Connect headphones to play on your watch.", kind: .info)
    }
    network.onChange { [weak self] _ in
      guard let self else { return }
      self.session?.invalidateAllDescriptors()
      if self.session != nil { self.nowPlaying.update(self) }
    }
    network.onPathSatisfied { [weak self] in
      guard let self else { return }
      self.socket?.reconnectNow()
      self.downloads.pump()
    }
    observeStreamingPolicy()
    phone.onCommand = { [weak self] command in self?.receive(command) }
    phone.start()
    serveIntents()
    restoreAtOnce()
  }

  /**
   * A saved account starts before the first frame: the root and its cached pages show at once
   * while the session and track summaries restore on the disk queue.
   */
  private func restoreAtOnce() {
    #if DEBUG
      guard TestHooks.allowsInstantRestore else { return }
    #endif
    switch accounts.loadState() {
    case .loaded(let account, let token):
      lockedAtLaunch = false
      start(account, token: token)
    case .locked:
      // Watch launched before first unlock: stay in `.launching` without broadcasting signedOut.
      lockedAtLaunch = true
    case .signedOut:
      lockedAtLaunch = false
      #if DEBUG
        // The hooks may sign in first: the launch screen stays until they have.
        if TestHooks.signsIn { return }
      #endif
      phase = .signedOut
    }
  }

  /// Restores the saved account, or applies the DEBUG launch hooks. The window calls it as it
  /// appears, and so does anything the system woke the app for without one; it runs once.
  func launch() async {
    let task = launchTask ?? Task { await restore() }
    launchTask = task
    await task.value
    while let accountStartTask { await accountStartTask.value }
  }

  private func restore() async {
    #if DEBUG
      if await TestHooks.apply(to: self) { return }
    #endif
    // Already started as the app was made (`restoreAtOnce`).
    guard account == nil else { return }
    switch accounts.loadState() {
    case .loaded(let account, let token):
      lockedAtLaunch = false
      start(account, token: token)
    case .locked:
      lockedAtLaunch = true
      launchTask = nil
    case .signedOut:
      lockedAtLaunch = false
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
    guard let account else {
      phone.receiveSignedOut(command)
      return
    }
    guard phone.prepareSignedIn(command, accountKey: account.key, allowsSignOut: account.method == .phone) == .execute else {
      return
    }
    let generation = accountGeneration
    switch command.action {
    case .download(let kind, let id, let title):
      do { try await downloads.request(kind, id, title: title) } catch { return }
    case .removeDownload(let kind, let id):
      do { try await downloads.removeDurable(kind, id) } catch { return }
    case .signOut: break
    }
    guard generation == accountGeneration else { return }
    phone.completeSignedIn(command)
    if command.action == .signOut { signOutLocally() }
  }

  private func resumeHeldDownloads(accountKey: String, generation: Int) {
    let previous = commandTask
    commandTask = Task {
      await previous?.value
      guard generation == accountGeneration else { return }
      var retry = false
      for command in phone.downloadsForSignIn(accountKey: accountKey) {
        guard generation == accountGeneration else { return }
        guard case .download(let kind, let id, let title) = command.action else { continue }
        do {
          try await downloads.request(kind, id, title: title)
          guard generation == accountGeneration else { return }
          phone.completeHeld(command)
        } catch {
          retry = true
        }
      }
      guard retry, generation == accountGeneration else { return }
      heldRetry?.cancel()
      heldRetry = Task {
        do { try await Task.sleep(for: .seconds(15)) } catch { return }
        guard generation == accountGeneration else { return }
        resumeHeldDownloads(accountKey: accountKey, generation: generation)
      }
    }
  }

  /// Woken in the background for what the iPhone queued: returns once it is taken and acted on.
  func receiveFromPhone() async {
    await launch()
    await phone.delivered()
    while let task = commandTask {
      await task.value
      if commandTask == task { break }
    }
    await downloads.listsRead(within: .seconds(10))
    // A moment for the status to reach the phone and the downloads' index the disk.
    try? await Task.sleep(for: .seconds(2))
  }

  // MARK: Connection

  var connection: ConnectionStatus {
    guard account != nil else { return .offline }
    let status = session?.connectionStatus ?? .offline
    if status == .online { return status }
    // Retrying a server that stopped answering is still offline; a first try, or one after a
    // short blip, is only connecting.
    return serverLost ? .offline : .connecting
  }

  var currentTrackId: String? { session?.currentTrackId }
  var currentEntryId: String? { session?.currentEntryId }
  var isSessionPlaying: Bool { session?.isPlaying ?? false }
  var queueRevision: Int { session?.queueRevision ?? 0 }
  var devicesRevision: Int { session?.devicesRevision ?? 0 }
  var outputRevision: Int { session?.outputRevision ?? 0 }

  private func setServerLost(_ lost: Bool) {
    guard serverLost != lost else { return }
    serverLost = lost
    downloads.pump()
    if session != nil { nowPlaying.update(self) }
  }

  /// The socket's state: an OS offline error marks the server lost immediately; other failed
  /// attempts wait briefly so short companion-proxy blips stay connecting rather than flickering.
  private func socketStatusChanged(_ status: SocketClient.Status) {
    switch status {
    case .waiting:
      if socket?.lastFailureWasOffline == true {
        serverLostTask?.cancel()
        serverLostTask = nil
        setServerLost(true)
        return
      }
      guard serverLostTask == nil, !serverLost else { return }
      serverLostTask = Task { [weak self] in
        try? await Task.sleep(for: .seconds(3.5))
        guard !Task.isCancelled, let self else { return }
        self.serverLostTask = nil
        if self.session?.connectionStatus != .online { self.setServerLost(true) }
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
    setServerLost(false)
    downloads.pump()
  }

  var isOffline: Bool { connection == .offline }

  /// The app came to the foreground: check the connection and carry on downloads.
  func becameActive() {
    if lockedAtLaunch, account == nil {
      Task { await launch() }
    }
    downloads.becameActive()
    socket?.reconnectNow()
    downloads.pump()
    syncDownloads()
  }

  func enteredBackground() async {
    let generation = accountGeneration
    while generation == accountGeneration {
      saveTask?.cancel()
      saveTask = nil
      let sessionRevision = sessionGeneration
      let trackRevision = tracks?.revision
      await saveSession(background: true)
      if sessionRevision == sessionGeneration && trackRevision == tracks?.revision { break }
    }
    await nowPlaying.flush()
  }

  /// Join ordinary requests. An invalidation during a read gets one forced follow-up.
  func syncDownloads(force: Bool = false) {
    guard session != nil, !isOffline else { return }
    if force { needsForcedSync = true }
    guard syncTask == nil else { return }
    let generation = accountGeneration
    syncTask = Task {
      repeat {
        guard generation == accountGeneration else { return }
        let force = needsForcedSync
        needsForcedSync = false
        await downloads.sync(force: force)
        guard generation == accountGeneration else { return }
      } while needsForcedSync
      syncTask = nil
    }
  }

  // MARK: Signing in

  /// Signs in with a server address, a username and a password. A two-factor account moves `signIn` to `.twoFactor`.
  func signIn(server: String, username: String, password: String) async {
    let attempt = nextSignInAttempt()
    guard let url = Self.serverURL(server) else {
      signIn = .failed("Enter your server’s address, like music.example.com.")
      return
    }
    signIn = .working("Signing in…")
    let api = APIClient(baseURL: url, token: { nil })
    do {
      let auth = try await api.call(.login(username: username, password: password, device: DeviceIdentity.device()))
      guard isCurrentAttempt(attempt) else { return }
      await complete(auth, server: url, method: .password)
    } catch {
      guard isCurrentAttempt(attempt) else { return }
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
    let challenge: String
    let server: URL
    switch signIn {
    case .twoFactor(let pending, let url), .twoFactorFailed(let pending, let url, _):
      (challenge, server) = (pending, url)
    default: return
    }
    let attempt = nextSignInAttempt()
    signIn = .working("Checking the code…")
    let api = APIClient(baseURL: server, token: { nil })
    do {
      let auth = try await api.call(.loginTwoFactor(challenge: challenge, code: code.filter { !$0.isWhitespace }, device: DeviceIdentity.device()))
      guard isCurrentAttempt(attempt) else { return }
      await complete(auth, server: server, method: .password)
    } catch {
      guard isCurrentAttempt(attempt) else { return }
      let apiError = error.asAPIError
      // An expired challenge cannot take another code: start again.
      signIn = apiError.code == "invalid_challenge" || apiError.code == "challenge_expired" ? .failed(apiError.userMessage) : .twoFactorFailed(challenge: challenge, server: server, message: apiError.userMessage)
    }
  }

  /// Shows a pairing code (and its QR) for the server, to approve on the phone or the web, and waits for it.
  func startPairing(server: String) async {
    let attempt = nextSignInAttempt()
    guard let url = Self.serverURL(server) else {
      signIn = .failed("Enter your server’s address, like music.example.com.")
      return
    }
    await pair(with: url, attempt: attempt, phoneAccountKey: nil)
  }

  /// Signs in through the paired iPhone: the phone names its server and approves this watch's pairing code itself.
  func signInWithPhone() async {
    let attempt = nextSignInAttempt()
    signIn = .working("Asking your iPhone…")
    do {
      let server = try await phone.requestServer()
      guard isCurrentAttempt(attempt) else { return }
      let key = accountKey(serverURL: server.serverURL, userId: server.userId)
      await pair(with: server.serverURL, attempt: attempt, phoneAccountKey: key)
    } catch {
      guard isCurrentAttempt(attempt) else { return }
      signIn = .failed((error as? LocalizedError)?.errorDescription ?? error.asAPIError.userMessage)
    }
  }

  func cancelSignIn() {
    _ = nextSignInAttempt()
    signIn = .idle
  }

  private func nextSignInAttempt() -> Int {
    pairingTask?.cancel()
    pairingTask = nil
    signInAttempt += 1
    return signInAttempt
  }

  private func isCurrentAttempt(_ attempt: Int) -> Bool {
    signInAttempt == attempt && !Task.isCancelled
  }

  private func pair(with server: URL, attempt: Int, phoneAccountKey: String?) async {
    signIn = .working("Getting a code…")
    let api = APIClient(baseURL: server, token: { nil })
    let pairing: Pairing
    do {
      pairing = try await api.call(.startPairing(device: DeviceIdentity.device()))
    } catch {
      guard isCurrentAttempt(attempt) else { return }
      signIn = .failed(error.asAPIError.userMessage)
      return
    }
    guard isCurrentAttempt(attempt) else { return }
    signIn = .pairing(PairingInfo(pairing, server: server, viaPhone: phoneAccountKey != nil))
    if let phoneAccountKey {
      do {
        try await phone.approve(userCode: pairing.userCode, accountKey: phoneAccountKey)
      } catch {
        guard isCurrentAttempt(attempt) else { return }
        signIn = .failed((error as? LocalizedError)?.errorDescription ?? error.asAPIError.userMessage)
        return
      }
    }
    guard isCurrentAttempt(attempt) else { return }
    pairingTask = Task { [weak self] in
      var interval = Double(max(1, pairing.intervalSeconds))
      let expires = Date().addingTimeInterval(Double(pairing.expiresInSeconds))
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(interval))
        guard let self, self.isCurrentAttempt(attempt) else { return }
        if Date() > expires {
          self.signIn = .failed("The code expired. Start again for a new one.")
          return
        }
        do {
          let reply = try await api.call(.pollPairing(deviceCode: pairing.deviceCode))
          guard self.isCurrentAttempt(attempt) else { return }
          switch reply {
          case .pending(let next): interval = Double(max(1, next))
          case .slowDown(let next): interval = Double(max(1, next))
          case .approved(let auth):
            // An older phone may not check the account before approving.
            let session = auth.checkedPairingSession(on: server, phoneAccountKey: phoneAccountKey) { token in
              let rejected = APIClient(baseURL: server, token: { token })
              Task { _ = try? await rejected.call(.logout) }
            }
            guard let session else {
              self.signIn = .failed(PhoneLink.LinkError.refused("account_changed").localizedDescription)
              return
            }
            await self.complete(session, server: server, method: phoneAccountKey == nil ? .pairing : .phone)
            return
          }
        } catch {
          guard self.isCurrentAttempt(attempt) else { return }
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
    if self.account != nil { tearDown(wipe: false) }
    let account = Account(serverURL: server, userId: auth.user.id, username: auth.user.username, displayName: auth.user.name, role: auth.user.role, method: method)
    accounts.save(account, token: auth.token)
    OnboardingMemory.server = server.absoluteString
    user = auth.user
    signIn = .idle
    let task = start(account, token: auth.token)
    let generation = accountGeneration
    await task.value
    if generation == accountGeneration { Haptics.success() }
  }

  /// Signs out of the server, and forgets the account's caches and downloads.
  func signOut() async {
    signOutLocally()
  }

  private func signOutLocally() {
    let signedOutAPI = api?.logoutClient()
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
    guard var components = URLComponents(string: value), let scheme = components.scheme?.lowercased(), ["http", "https"].contains(scheme),
          let host = components.host, !host.isEmpty else { return nil }
    components.scheme = scheme
    return components.url
  }

  // MARK: Account lifecycle

  nonisolated private func noteCellular(_ isCellular: Bool) {
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.network.noteTransaction(isCellular: isCellular) }
    }
  }

  @discardableResult
  private func start(_ account: Account, token: String) -> Task<Void, Never> {
    self.account = account
    accountGeneration += 1
    // Drop and persist other accounts' held downloads synchronously so signing out before async setup cannot revive them.
    _ = phone.downloadsForSignIn(accountKey: account.key)
    let generation = accountGeneration
    self.api?.cancelAll()
    let session = APIClient.makeSession { [weak self] isCellular in self?.noteCellular(isCellular) }
    let api = APIClient(baseURL: account.serverURL, token: { token }, session: session, ownsSession: true, onUnauthorized: { [weak self] in
      Task { @MainActor in
        guard let self, self.accountGeneration == generation else { return }
        self.expired()
      }
    })
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(account.folderName, isDirectory: true)
    let cache = ResponseCache(api: api, store: ResponseStore(directory: caches.appendingPathComponent("responses", isDirectory: true)))
    self.api = api
    self.cache = cache
    let tracks = TrackStore { list in try await api.call(.trackSummaries(list)) }
    self.tracks = tracks
    downloads.attach(account: account, cache: cache, tracks: tracks)
    mayOpenPlayerAtLaunch = route == nil
    phase = .ready

    let folder = Self.stateFolder(of: account)
    let task = Task {
      let restored = await withCheckedContinuation { continuation in
        Self.stateDisk.async {
          continuation.resume(returning: (
            Self.read(SavedSession.self, from: folder.appendingPathComponent("session.json")),
            Self.read([TrackSummary].self, from: folder.appendingPathComponent("tracks.json")) ?? []
          ))
        }
      }
      guard accountGeneration == generation else { return }
      begin(account, token: token, cache: cache, tracks: tracks, generation: generation, restored: restored)
      accountStartTask = nil
    }
    accountStartTask = task
    return task
  }

  private func begin(_ account: Account, token: String, cache: ResponseCache, tracks: TrackStore, generation: Int, restored: (SavedSession?, [TrackSummary])) {
    // A page or a resumed download can prime fresh summaries while the saved state is read.
    tracks.restore(restored.1.filter { tracks.summaries[TrackStore.key($0.id, $0.album?.id)] == nil })
    savedTrackRevision = tracks.revision
    lastSavedSession = restored.0
    let socket = SocketClient(baseURL: account.serverURL, token: { token }, onCellular: { [weak self] isCellular in self?.noteCellular(isCellular) })
    socket.onUnauthorized = { [weak self] in
      guard let self, self.accountGeneration == generation else { return }
      self.expired()
    }
    socket.onStatusChange = { [weak self] status in self?.socketStatusChanged(status) }
    let player = SessionPlayer(
      engine: playback.engine,
      resolvePlayback: { [weak self] entry in
        guard let self, self.accountGeneration == generation else { throw APIError.cancelled }
        return try await self.resolvePlayback(entry)
      },
      baseUrl: account.serverURL, normalization: settings.normalization, canBoost: false, limiter: false, systemVolume: true,
      onLoadError: { [weak self] _, error, willRetry in
        guard let self, self.accountGeneration == generation, !willRetry else { return }
        self.notice = Notice(error.asAPIError.userMessage, kind: .error)
      }
    )
    let session = SessionClient(transport: socket, device: DeviceIdentity.device(), player: player, restore: restored.0)
    session.onEvent = { [weak self] event in self?.onServerEvent(event) }
    self.socket = socket
    self.session = session

    subscriptions.append(socket.on("invalidate") { [weak self] args in
      guard let self, let invalidation = try? args.decode(Invalidation.self) else { return }
      self.tracks?.refreshInvalidated(invalidation.keys)
      Task { await cache.invalidate(invalidation) }
      if invalidation.roots.contains("likes") || invalidation.roots.contains("playlists") { self.syncDownloads(force: true) }
    })
    subscriptions.append(socket.on("changes") { [weak self] args in
      guard let self, let changes = try? args.decode(EntityChanges.self) else { return }
      self.tracks?.apply(changes)
      // A heart changed elsewhere (the iPhone) is newer than one changed here earlier.
      self.likeChanges.merge(changes.collectionLikes) { $1 }
      Task { await cache.apply(changes) }
    })
    sessionConfirmed = false
    playsHere = session.snapshot.isActiveDevice
    outputIsAway = session.snapshot.away != nil
    var lastConnection = session.connectionStatus
    subscriptions.append(session.subscribe { [weak self] snapshot in
      guard let self else { return }
      if self.playsHere != snapshot.isActiveDevice { self.playsHere = snapshot.isActiveDevice }
      if self.outputIsAway != (snapshot.away != nil) { self.outputIsAway = snapshot.away != nil }
      if lastConnection != snapshot.connection {
        lastConnection = snapshot.connection
        self.sessionConnectionChanged(snapshot.connection)
        if snapshot.connection == .online { self.syncDownloads() }
      }
      self.noteDisconnectedOutput(snapshot)
      if !self.sessionConfirmed, snapshot.connection == .online { self.confirmSession(snapshot) }
      self.sessionGeneration += 1
      self.scheduleSave()
      self.nowPlaying.update(self)
    })
    trackChanges = Task { [weak self] in
      var pending = session.hasPendingCommands
      let changes = Observations { (tracks.revision, session.hasPendingCommands) }
      for await (revision, hasPending) in changes {
        guard !Task.isCancelled, let self, self.accountGeneration == generation else { return }
        // A command acknowledgement can leave the visible snapshot unchanged.
        if hasPending != pending {
          pending = hasPending
          self.sessionGeneration += 1
        }
        if revision != self.savedTrackRevision || self.sessionGeneration != self.savedSessionGeneration { self.scheduleSave() }
        self.nowPlaying.update(self)
      }
    }

    playback.attach(client: session, tracks: tracks, baseURL: account.serverURL)
    resumeHeldDownloads(accountKey: account.key, generation: generation)
    session.start()
    socket.start()
    nowPlaying.update(self)
    SquirmyShortcuts.updateAppShortcutParameters()
    if !downloads.isRestoring { sendPhoneStatus() }
    syncDownloads()

    startupTask?.cancel()
    startupTask = Task { [weak self] in
      await self?.warmStartup(cache: cache, generation: generation)
    }
  }

  private func warmStartup(cache: ResponseCache, generation: Int) async {
    async let user: Void = fetchStartupUser(cache: cache, generation: generation)
    async let settings: Void = fetchStartupSettings(cache: cache, generation: generation)
    // Menus offer Pin from the first moment they show.
    async let pins: Void = refreshPinBook()
    // Home opens filled, and has something to show offline even if it was never opened.
    async let home: Void = fetchStartupHome(cache: cache)
    _ = await (user, settings, pins, home)
    if accountGeneration == generation { startupTask = nil }
  }

  private func fetchStartupUser(cache: ResponseCache, generation: Int) async {
    guard let user = try? await cache.fetch(.me), accountGeneration == generation else { return }
    self.user = user
  }

  private func fetchStartupSettings(cache: ResponseCache, generation: Int) async {
    guard let settings = try? await cache.fetch(.settings), accountGeneration == generation else { return }
    self.settings.adopt(settings)
    session?.setNormalization(self.settings.normalization)
  }

  private nonisolated func fetchStartupHome(cache: ResponseCache) async {
    _ = try? await cache.fetch(.home())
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
    accountGeneration += 1
    heldRetry?.cancel()
    heldRetry = nil
    MusicMemory.clear()
    RecentResults.shared.signedOut(account, wipe: wipe)
    cancelSignIn()
    accountStartTask?.cancel()
    accountStartTask = nil
    trackChanges?.cancel()
    trackChanges = nil
    syncTask?.cancel()
    syncTask = nil
    startupTask?.cancel()
    startupTask = nil
    needsForcedSync = false
    saveTask?.cancel()
    saveTask = nil
    writeTask = nil
    sessionGeneration = 0
    savedSessionGeneration = 0
    savedTrackRevision = 0
    lastSavedSession = nil
    for item in subscriptions { item.cancel() }
    subscriptions = []
    session?.dispose()
    session = nil
    socket?.stop()
    playback.detach()
    downloads.detach(wiping: wipe ? account : nil)
    nowPlaying.clear()
    if wipe, let cache { Task { await cache.store.clear() } }
    if wipe, let folder = stateFolder { Self.stateDisk.async { try? FileManager.default.removeItem(at: folder) } }
    tracks?.clear()
    api?.cancelAll()
    api = nil
    cache = nil
    tracks = nil
    socket = nil
    account = nil
    user = nil
    pinBook = nil
    likeChanges = [:]
    likeAttempts = [:]
    sessionConfirmed = false
    playsHere = false
    outputIsAway = false
    graceTask?.cancel()
    disconnectedOutput = nil
    mayOpenPlayerAtLaunch = false
    serverLostTask?.cancel()
    serverLostTask = nil
    serverLost = false
    SquirmyShortcuts.updateAppShortcutParameters()
    Task { await ArtworkLoader.shared.clearMemory() }
  }

  /// Signs out on the server and wipes everything on the watch: account, caches, downloads (the DEBUG `SQUIRMY_RESET`).
  func reset() async {
    let logoutAPI = api?.logoutClient() ?? accounts.load().flatMap { saved in
      APIClient(baseURL: saved.account.serverURL, token: { saved.token }).logoutClient()
    }
    tearDown(wipe: true)
    let generation = accountGeneration
    accounts.wipe()
    settings.reset()
    phone.reset()
    await ArtworkLoader.shared.clear()
    guard generation == accountGeneration else {
      if let logoutAPI { Task { _ = try? await logoutAPI.call(.logout) } }
      return
    }
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    try? FileManager.default.removeItem(at: support.appendingPathComponent("Downloads"))
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      Self.stateDisk.async {
        try? FileManager.default.removeItem(at: support.appendingPathComponent("State"))
        continuation.resume()
      }
    }
    guard generation == accountGeneration else {
      if let logoutAPI { Task { _ = try? await logoutAPI.call(.logout) } }
      return
    }
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    for item in (try? FileManager.default.contentsOfDirectory(at: caches, includingPropertiesForKeys: nil)) ?? [] { try? FileManager.default.removeItem(at: item) }
    phase = .signedOut
    if let logoutAPI {
      _ = try? await logoutAPI.call(.logout)
    }
  }

  // MARK: Playback plumbing

  /// The stream quality for the network the watch is on now.
  var streamQuality: StreamQuality { network.isCellular ? settings.cellularQuality : settings.streamQuality }

  private func observeStreamingPolicy() {
    withObservationTracking {
      _ = settings.streamQuality
      _ = settings.cellularQuality
      _ = settings.streamOnCellular
    } onChange: { [weak self] in
      Task { @MainActor in
        guard let self else { return }
        self.observeStreamingPolicy()
        self.session?.invalidateAllDescriptors()
      }
    }
  }

  private func checkStreamingAllowed() throws {
    if network.isCellular && !settings.streamOnCellular {
      throw APIError(status: 0, code: "offline", message: "Streaming on cellular is off.")
    }
  }

  private func resolvePlayback(_ entry: QueueEntry) async throws -> PlaybackDescriptor {
    let generation = accountGeneration
    await downloads.waitForRestore()
    guard generation == accountGeneration else { throw APIError.cancelled }
    if let local = downloads.localFile(trackId: entry.trackId, albumId: entry.albumId) { return local.file.descriptor(fileURL: local.url) }
    guard let api else { throw APIError.signedOut }
    try checkStreamingAllowed()
    let descriptor = try await api.call(.playback(entry.trackId, PlaybackQuery(albumId: entry.albumId, quality: streamQuality, intent: .play)))
    guard generation == accountGeneration else { throw APIError.cancelled }
    try checkStreamingAllowed()
    return descriptor
  }

  private func onServerEvent(_ event: ServerEvent) {
    switch event {
    case .playbackFailed(let trackId, _):
      let title = tracks?.peek(trackId, nil)?.title
      notice = Notice(title.map { "“\($0)” couldn’t be played." } ?? "A song couldn’t be played.", kind: .error)
    default: break
    }
  }

  func flushNowPlaying() async {
    await nowPlaying.flush()
  }

  /// Saves at most every 2 seconds, and never later: a session that keeps changing is still saved.
  private func scheduleSave() {
    guard saveTask == nil else { return }
    saveTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(2))
      guard !Task.isCancelled, let self else { return }
      let sessionGeneration = self.sessionGeneration
      let trackRevision = self.tracks?.revision
      await self.saveSession()
      guard !Task.isCancelled else { return }
      self.saveTask = nil
      if self.sessionGeneration != sessionGeneration || self.tracks?.revision != trackRevision { self.scheduleSave() }
    }
  }

  private func saveSession(background: Bool = false) async {
    let generation = accountGeneration
    // Let the current atomic writes finish before taking another snapshot. All intervening
    // changes then collapse into the latest session and the latest set of summaries.
    while let writeTask {
      await writeTask.value
      guard generation == accountGeneration else { return }
    }
    guard let session, let tracks, let folder = stateFolder else { return }
    let revision = sessionGeneration
    var changedSession: SavedSession?
    if background || revision != savedSessionGeneration {
      let current = session.save()
      // Transient device, connection and signal events do not change the persisted session.
      var previous = lastSavedSession
      previous?.savedAt = current.savedAt
      if previous != current || (background && playsHere && isSessionPlaying) {
        changedSession = current
      } else {
        savedSessionGeneration = revision
      }
    }
    let state = changedSession
    let trackRevision = tracks.revision
    let summaries = savedTrackRevision == trackRevision ? nil : tracks.saved()
    guard state != nil || summaries != nil else { return }
    let task = Task {
      guard accountGeneration == generation else { return }
      let (sessionWritten, tracksWritten) = await withCheckedContinuation { continuation in
        Self.stateDisk.async {
          try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
          continuation.resume(returning: (
            Self.write(state, to: folder.appendingPathComponent("session.json")),
            Self.write(summaries, to: folder.appendingPathComponent("tracks.json"))
          ))
        }
      }
      guard accountGeneration == generation else { return }
      if sessionWritten, let state {
        lastSavedSession = state
        savedSessionGeneration = revision
      }
      if tracksWritten { savedTrackRevision = trackRevision }
      writeTask = nil
    }
    writeTask = task
    await task.value
  }

  private nonisolated static func write<T: Encodable>(_ value: T?, to url: URL) -> Bool {
    guard let value else { return false }
    return (try? JSONEncoder().encode(value).write(to: url, options: .atomic)) != nil
  }

  private var stateFolder: URL? { account.map(Self.stateFolder(of:)) }

  private static func stateFolder(of account: Account) -> URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("State", isDirectory: true).appendingPathComponent(account.folderName, isDirectory: true)
  }

  private nonisolated static func read<T: Decodable>(_ type: T.Type, from url: URL) -> T? {
    guard let data = try? Data(contentsOf: url) else { return nil }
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
