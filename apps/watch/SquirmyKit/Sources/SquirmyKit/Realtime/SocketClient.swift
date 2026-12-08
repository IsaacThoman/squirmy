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
  /// Every change of `status`, including a first attempt that failed (which `onConnectionChange` does not report).
  public var onStatusChange: (@MainActor (Status) -> Void)?
  /// The server refused the token: the app signs out. The client stops.
  public var onUnauthorized: (@MainActor () -> Void)?

  private let baseURL: URL
  private let token: @MainActor () -> String?
  private let urlSession: URLSession
  private let scheduler: Scheduler
  private let connectionListeners = Listeners<Bool>()
  private var eventListeners: [String: Listeners<SocketArguments>] = [:]

  private var generation = 0
  private var sid: String?
  private var pingInterval: Double = 25_000
  private var pingTimeout: Double = 20_000
  private var maxPayload = 1_000_000
  private var outbox: [Data] = []
  private var posting = false
  private var polling = false
  private var nextAckId = 0
  private var acks: [Int: (callback: @MainActor (Result<SocketArguments, TransportError>) -> Void, timer: Cancellable)] = [:]
  private var watchdog: Cancellable?
  private var retry: Cancellable?
  private var failures = 0

  public init(baseURL: URL, token: @escaping @MainActor () -> String?, urlSession: URLSession? = nil, scheduler: Scheduler = SystemScheduler.shared) {
    self.baseURL = baseURL
    self.token = token
    self.scheduler = scheduler
    if let urlSession {
      self.urlSession = urlSession
    } else {
      let configuration = URLSessionConfiguration.default
      configuration.httpCookieStorage = nil
      configuration.httpShouldSetCookies = false
      configuration.urlCache = nil
      configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
      configuration.waitsForConnectivity = false
      self.urlSession = URLSession(configuration: configuration)
    }
  }

  // MARK: Lifecycle

  /// Connects, and keeps reconnecting until `stop`.
  public func start() {
    guard status == .stopped else { return }
    open()
  }

  /// Disconnects and stays disconnected.
  public func stop() {
    guard status != .stopped else { return }
    let wasConnected = isConnected
    let sid = self.sid
    reset()
    status = .stopped
    retry?.cancel()
    retry = nil
    if let sid { sendClose(sid) }
    if wasConnected { connectionListeners.emit(false) }
  }

  /**
   * Tries again now rather than at the next backoff step (the network came back, the app came
   * to the foreground). When connected, checks the connection is still alive by its heartbeat.
   */
  public func reconnectNow() {
    switch status {
    case .stopped, .connecting: return
    case .waiting:
      retry?.cancel()
      retry = nil
      failures = 0
      open()
    case .connected:
      armWatchdog()
    }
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
    guard isConnected, let packet = try? SocketPacket.encodeEvent(event, payload, ackId: nil) else { return }
    send(packet)
  }

  public func request(_ event: String, _ payload: any Encodable & Sendable, timeoutMs: Double, _ callback: @escaping @MainActor (Result<SocketArguments, TransportError>) -> Void) {
    guard isConnected else {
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
    acks[id] = (callback, timer)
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
    reset()
    guard let token = token() else {
      status = .stopped
      onUnauthorized?()
      return
    }
    status = .connecting
    let generation = self.generation
    var request = URLRequest(url: url(sid: nil), timeoutInterval: 15)
    request.httpMethod = "GET"
    Task { @MainActor [weak self] in
      guard let self else { return }
      let result = await self.exchange(request)
      guard generation == self.generation else { return }
      guard case .success(let body) = result else { return self.fail() }
      let packets = EnginePacket.decodePayload(body)
      guard case .open(let handshake) = packets.first else { return self.fail() }
      self.sid = handshake.sid
      self.pingInterval = handshake.pingInterval
      self.pingTimeout = handshake.pingTimeout
      self.maxPayload = handshake.maxPayload ?? self.maxPayload
      self.armWatchdog()
      guard let connect = try? SocketPacket.encodeConnect(token: token) else { return self.fail() }
      self.send(connect)
      self.handle(Array(packets.dropFirst()), generation: generation)
      self.poll()
    }
  }

  /// Forgets the engine.io session: answers waiting acks with `disconnected`, drops the outbox.
  private func reset() {
    generation += 1
    sid = nil
    outbox = []
    posting = false
    polling = false
    watchdog?.cancel()
    watchdog = nil
    let waiting = acks
    acks = [:]
    for (_, pending) in waiting.sorted(by: { $0.key < $1.key }) {
      pending.timer.cancel()
      pending.callback(.failure(.disconnected))
    }
  }

  /// The connection was lost: tells the listeners and tries again after a backoff.
  private func fail() {
    guard status != .stopped else { return }
    let wasConnected = isConnected
    reset()
    status = .waiting
    failures += 1
    // 0.5 s, 1 s, 2 s, 4 s, then every 5 s, with jitter so devices do not reconnect in step.
    let delay = min(5000, 500 * pow(2, Double(min(failures - 1, 4)))) * Double.random(in: 0.8...1.2)
    retry?.cancel()
    retry = scheduler.after(delay) { [weak self] in
      guard let self, self.status == .waiting else { return }
      self.retry = nil
      self.open()
    }
    if wasConnected { connectionListeners.emit(false) }
  }

  private func armWatchdog() {
    watchdog?.cancel()
    let generation = self.generation
    watchdog = scheduler.after(pingInterval + pingTimeout + 1000) { [weak self] in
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
    Task { @MainActor [weak self] in
      guard let self else { return }
      let result = await self.exchange(request)
      guard generation == self.generation else { return }
      self.polling = false
      guard case .success(let body) = result else { return self.fail() }
      self.handle(EnginePacket.decodePayload(body), generation: generation)
      if generation == self.generation { self.poll() }
    }
  }

  private func send(_ packet: Data) {
    outbox.append(packet)
    flush()
  }

  private func flush() {
    guard let sid, !posting, !outbox.isEmpty else { return }
    // As many packets as fit in the server's payload limit; a single larger one goes alone.
    var batch: [Data] = []
    var size = 0
    while let next = outbox.first, batch.isEmpty || size + next.count + 1 <= maxPayload {
      batch.append(next)
      size += next.count + 1
      outbox.removeFirst()
    }
    posting = true
    let generation = self.generation
    var request = URLRequest(url: url(sid: sid), timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
    request.httpBody = EnginePacket.encodePayload(batch)
    Task { @MainActor [weak self] in
      guard let self else { return }
      let result = await self.exchange(request)
      guard generation == self.generation else { return }
      self.posting = false
      guard case .success = result else { return self.fail() }
      self.flush()
    }
  }

  private func sendClose(_ sid: String) {
    var request = URLRequest(url: url(sid: sid), timeoutInterval: 5)
    request.httpMethod = "POST"
    request.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
    request.httpBody = Data("1".utf8)
    let session = urlSession
    Task { _ = try? await session.data(for: request) }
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

  private func handle(_ packets: [EnginePacket], generation: Int) {
    for packet in packets {
      // A packet may have closed the connection; the rest belong to it.
      guard generation == self.generation else { return }
      switch packet {
      case .ping:
        armWatchdog()
        send(Data("3".utf8))
      case .close:
        fail()
      case .message(let message):
        handle(message)
      case .open, .pong, .noop, .unsupported:
        break
      }
    }
  }

  private func handle(_ packet: SocketPacket) {
    switch packet {
    case .connect:
      guard status == .connecting else { return }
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
      pending.callback(.success(SocketArguments(json: json)))
    case .event(let name, let json, _):
      eventListeners[name]?.emit(SocketArguments(json: json, offset: 1))
    }
  }
}
