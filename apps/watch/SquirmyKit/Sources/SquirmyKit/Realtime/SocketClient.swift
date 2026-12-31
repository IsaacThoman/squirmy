import Foundation

/**
 * A socket.io v4 client over engine.io HTTP long-polling, the one transport that works the
 * same on every watch network path (Wi-Fi, cellular, and through the paired iPhone, where
 * watchOS does not allow WebSockets for most apps).
 *
 * Engine.io allows one GET and one POST in flight per session id: a second concurrent one
 * closes the session. So reads are a single loop of GETs, and writes go through an outbox sent
 * as one batched POST at a time.
 *
 * It reconnects by itself with backoff while started, and treats a missed heartbeat (no ping
 * for `pingInterval + pingTimeout`, as after the watch suspended the app) as a lost connection.
 * Callbacks run on the main actor in the order the server sent the packets, so a command's ack
 * is seen before the `session:state` that includes it.
 */
@MainActor
public final class SocketClient: SessionTransport {
  public enum Status: String, Sendable {
    case stopped, connecting, connected, waiting
  }

  public private(set) var status: Status = .stopped {
    didSet { if status != oldValue { onStatusChange?(status) } }
  }
  public var isConnected: Bool { status == .connected }
  /// True when the latest transport failure was an OS-reported offline URL error.
  public private(set) var lastFailureWasOffline = false
  /// Every change of `status`, including a first attempt that failed (which `onConnectionChange` does not report).
  public var onStatusChange: (@MainActor (Status) -> Void)?
  /// The server refused the token: the app signs out. The client stops.
  public var onUnauthorized: (@MainActor () -> Void)?

  private let baseURL: URL
  private let token: @MainActor () -> String?
  private let urlSession: URLSession
  private let ownsSession: Bool
  private let scheduler: Scheduler
  private let connectionListeners = Listeners<Bool>()
  private var eventListeners: [String: Listeners<SocketArguments>] = [:]

  private var generation = 0
  private var sid: String?
  private var pingInterval: Double = 25_000
  private var pingTimeout: Double = 20_000
  private var maxPayload = 1_000_000
  private var outbox = FIFO<Data>()
  private let decoder = SocketDecoder()
  private var getTask: Task<Void, Never>?
  private var postTask: Task<Void, Never>?
  private var closeTask: URLSessionDataTask?
  private var networkAvailable = true
  private var lastPing: Double = 0
  private var posting = false
  private var polling = false
  private var nextAckId = 0
  private var acks: [Int: (event: String, callback: @MainActor (Result<SocketArguments, TransportError>) -> Void, timer: Cancellable)] = [:]
  private var watchdog: Cancellable?
  private var connectTimer: Cancellable?
  private var retry: Cancellable?
  private var failures = 0

  public init(baseURL: URL, token: @escaping @MainActor () -> String?, urlSession: URLSession? = nil, scheduler: Scheduler = SystemScheduler.shared, onCellular: (@Sendable (Bool) -> Void)? = nil) {
    self.baseURL = baseURL
    self.token = token
    self.scheduler = scheduler
    if let urlSession {
      self.urlSession = urlSession
      self.ownsSession = false
    } else {
      let configuration = URLSessionConfiguration.default
      configuration.httpCookieStorage = nil
      configuration.httpShouldSetCookies = false
      configuration.urlCache = nil
      configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
      configuration.waitsForConnectivity = false
      let delegate = onCellular.map(NetworkMetricsDelegate.init(onCellular:))
      self.urlSession = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
      self.ownsSession = true
    }
  }

  isolated deinit {
    getTask?.cancel()
    postTask?.cancel()
    closeTask?.cancel()
    watchdog?.cancel()
    connectTimer?.cancel()
    retry?.cancel()
    if ownsSession { urlSession.invalidateAndCancel() }
  }

  // MARK: Lifecycle

  /// Connects, and keeps reconnecting until `stop`.
  public func start() {
    guard status == .stopped else { return }
    if networkAvailable { open() } else { status = .waiting }
  }

  /// Disconnects and stays disconnected.
  public func stop() {
    guard status != .stopped else { return }
    let wasConnected = isConnected
    let sid = self.sid
    retry?.cancel()
    retry = nil
    lastFailureWasOffline = false
    let waiting = reset()
    if let sid { sendClose(sid) }
    status = .stopped
    for callback in waiting { callback(.failure(.disconnected)) }
    if wasConnected { connectionListeners.emit(false) }
  }

  /**
   * Tries again now rather than at the next backoff step (the network came back, the app came
   * to the foreground). When connected or connecting, checks the connection is still alive by its heartbeat.
   */
  public func reconnectNow() {
    guard networkAvailable else { return }
    switch status {
    case .stopped: return
    case .waiting:
      retry?.cancel()
      retry = nil
      failures = 0
      open()
    case .connecting, .connected:
      if lastPing > 0, scheduler.now() - lastPing >= heartbeatLimit {
        fail()
        reconnectNow()
      }
    }
  }

  /// Suspend attempts while offline and resume immediately on the next usable path.
  public func setNetworkAvailable(_ available: Bool) {
    guard networkAvailable != available else { return }
    networkAvailable = available
    guard status != .stopped else { return }
    if available { reconnectNow() } else { fail() }
  }

  // MARK: SessionTransport

  public func onConnectionChange(_ listener: @escaping @MainActor (Bool) -> Void) -> Cancellable {
    connectionListeners.add(listener)
  }

  public func on(_ event: String, _ listener: @escaping @MainActor (SocketArguments) -> Void) -> Cancellable {
    let listeners = eventListeners[event] ?? Listeners<SocketArguments>()
    eventListeners[event] = listeners
    return listeners.add(listener)
  }

  public func emit(_ event: String, _ payload: any Encodable & Sendable) {
    guard isConnected, sid != nil, let packet = try? SocketPacket.encodeEvent(event, payload, ackId: nil) else { return }
    send(packet)
  }

  public func request(_ event: String, _ payload: any Encodable & Sendable, timeoutMs: Double, _ callback: @escaping @MainActor (Result<SocketArguments, TransportError>) -> Void) {
    guard isConnected, sid != nil else {
      scheduler.after(0) { callback(.failure(.disconnected)) }
      return
    }
    let id = nextAckId
    nextAckId += 1
    guard let packet = try? SocketPacket.encodeEvent(event, payload, ackId: id) else {
      scheduler.after(0) { callback(.failure(.disconnected)) }
      return
    }
    let timer = scheduler.after(timeoutMs) { [weak self] in
      guard let self, let pending = self.acks.removeValue(forKey: id) else { return }
      pending.callback(.failure(.timeout))
    }
    acks[id] = (event, callback, timer)
    send(packet)
  }

  // MARK: Engine.io

  private func url(sid: String?) -> URL {
    var components = URLComponents(url: baseURL.appendingPathComponent("socket.io/"), resolvingAgainstBaseURL: false)!
    var items = [URLQueryItem(name: "EIO", value: "4"), URLQueryItem(name: "transport", value: "polling"), URLQueryItem(name: "t", value: String(UInt32.random(in: 0..<UInt32.max), radix: 36))]
    if let sid { items.append(URLQueryItem(name: "sid", value: sid)) }
    components.queryItems = items
    return components.url!
  }

  private func open() {
    let waiting = reset()
    guard let token = token() else {
      status = .stopped
      for callback in waiting { callback(.failure(.disconnected)) }
      onUnauthorized?()
      return
    }
    status = .connecting
    let generation = self.generation
    for callback in waiting { callback(.failure(.disconnected)) }
    guard generation == self.generation, status == .connecting else { return }
    var request = URLRequest(url: url(sid: nil), timeoutInterval: 15)
    request.httpMethod = "GET"
    getTask = Task { @MainActor [weak self] in
      guard let self else { return }
      let result = await self.exchange(request)
      guard generation == self.generation else { return }
      guard case .success(let body) = result else {
        if case .failure(let error) = result { self.fail(offline: Self.isImmediateOffline(error)) }
        return
      }
      let packets = await self.decoder.decode(body, requests: [:])
      guard generation == self.generation else { return }
      guard case .open(let handshake) = packets.first?.engine else { return self.fail() }
      self.sid = handshake.sid
      self.pingInterval = Self.clampHeartbeat(handshake.pingInterval, fallback: 25_000)
      self.pingTimeout = Self.clampHeartbeat(handshake.pingTimeout, fallback: 20_000)
      self.maxPayload = max(1, handshake.maxPayload ?? 1_000_000)
      self.receivedHeartbeat()
      self.connectTimer?.cancel()
      self.connectTimer = self.scheduler.after(15_000) { [weak self] in
        guard let self, generation == self.generation, self.status == .connecting else { return }
        self.fail()
      }
      guard let connect = try? SocketPacket.encodeConnect(token: token) else { return self.fail() }
      self.send(connect)
      self.handle(packets.dropFirst(), generation: generation)
      if generation == self.generation { self.poll() }
    }
  }

  private static func clampHeartbeat(_ value: Double, fallback: Double) -> Double {
    guard value.isFinite, value > 0 else { return fallback }
    return min(300_000, max(100, value))
  }

  private static func isImmediateOffline(_ error: Error) -> Bool {
    guard let urlError = error as? URLError else { return false }
    switch urlError.code {
    case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff:
      return true
    default:
      return false
    }
  }

  /// Forgets the engine.io session: returns waiting ack callbacks and drops the outbox.
  private func reset() -> [@MainActor (Result<SocketArguments, TransportError>) -> Void] {
    generation += 1
    sid = nil
    getTask?.cancel()
    getTask = nil
    postTask?.cancel()
    postTask = nil
    closeTask?.cancel()
    closeTask = nil
    outbox = FIFO()
    posting = false
    polling = false
    watchdog?.cancel()
    watchdog = nil
    connectTimer?.cancel()
    connectTimer = nil
    let waiting = acks
    acks = [:]
    return waiting.sorted(by: { $0.key < $1.key }).map { _, pending in
      pending.timer.cancel()
      return pending.callback
    }
  }

  /// The connection was lost: tells the listeners and tries again after a backoff.
  private func fail(offline: Bool = false) {
    guard status != .stopped else { return }
    let wasConnected = isConnected
    lastFailureWasOffline = offline
    let waiting = reset()
    let generation = self.generation
    failures += 1
    // 0.5 s, 1 s, 2 s, 4 s, then every 5 s, with jitter so devices do not reconnect in step.
    let delay = min(5000, 500 * pow(2, Double(min(failures - 1, 4)))) * Double.random(in: 0.8...1.2)
    retry?.cancel()
    retry = nil
    status = .waiting
    for callback in waiting { callback(.failure(.disconnected)) }
    if wasConnected { connectionListeners.emit(false) }
    guard generation == self.generation, status == .waiting, networkAvailable else { return }
    retry = scheduler.after(delay) { [weak self] in
      guard let self, generation == self.generation, self.status == .waiting else { return }
      self.retry = nil
      self.open()
    }
  }

  private var heartbeatLimit: Double { pingInterval + pingTimeout + 1000 }

  private func receivedHeartbeat() {
    lastPing = scheduler.now()
    watchdog?.cancel()
    let generation = self.generation
    watchdog = scheduler.after(heartbeatLimit) { [weak self] in
      guard let self, generation == self.generation else { return }
      self.fail()
    }
  }

  private func poll() {
    guard let sid, !polling else { return }
    polling = true
    let generation = self.generation
    var request = URLRequest(url: url(sid: sid), timeoutInterval: (pingInterval + pingTimeout) / 1000 + 5)
    request.httpMethod = "GET"
    getTask = Task { @MainActor [weak self] in
      guard let self else { return }
      let result = await self.exchange(request)
      guard generation == self.generation else { return }
      guard case .success(let body) = result else {
        if case .failure(let error) = result { self.fail(offline: Self.isImmediateOffline(error)) }
        return
      }
      let packets = await self.decoder.decode(body, requests: self.acks.mapValues(\.event))
      guard generation == self.generation else { return }
      self.polling = false
      self.handle(packets[...], generation: generation)
      if generation == self.generation { self.poll() }
    }
  }

  private func send(_ packet: Data) {
    outbox.append(packet)
    flush()
  }

  private func flush() {
    guard let sid, !posting, outbox.count > 0 else { return }
    // As many packets as fit in the server's payload limit; a single larger one goes alone.
    var batch: [Data] = []
    var size = 0
    while let next = outbox.first {
      let separator = batch.isEmpty ? 0 : 1
      if !batch.isEmpty && next.count >= maxPayload - size { break }
      batch.append(next)
      size += next.count + separator
      outbox.pop()
    }
    posting = true
    let generation = self.generation
    var request = URLRequest(url: url(sid: sid), timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
    postTask = Task { @MainActor [weak self] in
      request.httpBody = await SocketDecoder.encode(batch)
      guard !Task.isCancelled else { return }
      guard let self else { return }
      let result = await self.exchange(request)
      guard generation == self.generation else { return }
      self.posting = false
      guard case .success = result else {
        if case .failure(let error) = result { self.fail(offline: Self.isImmediateOffline(error)) }
        return
      }
      self.flush()
    }
  }

  private func sendClose(_ sid: String) {
    var request = URLRequest(url: url(sid: sid), timeoutInterval: 5)
    request.httpMethod = "POST"
    request.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
    request.httpBody = Data("1".utf8)
    closeTask = urlSession.dataTask(with: request)
    closeTask?.resume()
  }

  private func exchange(_ request: URLRequest) async -> Result<Data, Error> {
    do {
      let (data, response) = try await urlSession.data(for: request)
      guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { return .failure(URLError(.badServerResponse)) }
      return .success(data)
    } catch {
      return .failure(error)
    }
  }

  // MARK: Packets

  private func handle(_ packets: ArraySlice<SocketDecoder.Packet>, generation: Int) {
    for packet in packets {
      // A packet may have closed the connection; the rest belong to it.
      guard generation == self.generation else { return }
      switch packet.engine {
      case .ping:
        receivedHeartbeat()
        send(Data("3".utf8))
      case .close:
        fail()
      case .message(let message):
        handle(message, arguments: packet.arguments)
      case .open, .pong, .noop, .unsupported:
        break
      }
    }
  }

  private func handle(_ packet: SocketPacket, arguments: SocketArguments?) {
    switch packet {
    case .connect:
      guard status == .connecting else { return }
      connectTimer?.cancel()
      connectTimer = nil
      lastFailureWasOffline = false
      status = .connected
      failures = 0
      connectionListeners.emit(true)
    case .connectError(let message):
      if message == "unauthorized" {
        stop()
        onUnauthorized?()
      } else {
        fail()
      }
    case .disconnect:
      // The server closed the socket (the session token expired): connecting again authenticates afresh.
      fail()
    case .ack(let id, let json):
      guard let pending = acks.removeValue(forKey: id) else { return }
      pending.timer.cancel()
      pending.callback(.success(arguments ?? SocketArguments(json: json)))
    case .event(let name, let json, _):
      eventListeners[name]?.emit(arguments ?? SocketArguments(json: json, offset: 1))
    }
  }
}
