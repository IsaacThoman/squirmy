import Foundation
import Synchronization

/**
 * Reports whether completed HTTP network transactions used the cellular radio.
 * On watchOS (Apple TN3135), `NWPathMonitor` stays `.unsatisfied` outside active audio
 * sessions and cannot see the companion iPhone proxy, whereas `URLSessionTaskTransactionMetrics`
 * reports the real interface taken by each request.
 */
public final class NetworkMetricsDelegate: NSObject, URLSessionTaskDelegate, Sendable {
  private let onCellular: @Sendable (Bool) -> Void

  public init(onCellular: @escaping @Sendable (Bool) -> Void) {
    self.onCellular = onCellular
  }

  public func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
    guard let metric = metrics.transactionMetrics.last(where: { $0.resourceFetchType == .networkLoad && $0.response != nil }) else {
      return
    }
    onCellular(metric.isCellular)
  }
}

/**
 * The native API over HTTP: sends an `Endpoint` with the account's token and decodes its
 * answer, or throws an `APIError` with the server's code. Safe to use from any task.
 */
public final class APIClient: Sendable {
  private final class RequestGate: Sendable {
    private let continuation: Mutex<CheckedContinuation<(Data, URLResponse), any Error>?>

    init(_ continuation: CheckedContinuation<(Data, URLResponse), any Error>) {
      self.continuation = Mutex(continuation)
    }

    func resume(returning value: (Data, URLResponse)) {
      let pending = continuation.withLock { slot in
        let current = slot
        slot = nil
        return current
      }
      pending?.resume(returning: value)
    }

    func resume(throwing error: any Error) {
      let pending = continuation.withLock { slot in
        let current = slot
        slot = nil
        return current
      }
      pending?.resume(throwing: error)
    }
  }

  private struct ActiveRequest: Sendable {
    var task: URLSessionDataTask
    var gate: RequestGate
  }

  private struct RequestState: Sendable {
    var closed = false
    var activeTasks: [UUID: ActiveRequest] = [:]
  }

  /// The server root (`https://music.example.com`), without `/api/v1`.
  public let baseURL: URL
  private let token: @Sendable () -> String?
  private let session: URLSession
  private let ownsSession: Bool
  private let onUnauthorized: @Sendable () -> Void
  private let client: String
  private let state = Mutex(RequestState())

  public init(
    baseURL: URL,
    token: @escaping @Sendable () -> String?,
    session: URLSession = APIClient.defaultSession,
    ownsSession: Bool = false,
    client: String = "watch",
    onUnauthorized: @escaping @Sendable () -> Void = {}
  ) {
    self.baseURL = baseURL
    self.token = token
    self.session = session
    // Other clients still use the shared session for sign-in and logout.
    self.ownsSession = ownsSession && session !== Self.defaultSession
    self.client = client
    self.onUnauthorized = onUnauthorized
  }

  deinit {
    // Invalidate an owned URLSession only once no APIClient reference remains anywhere, so a
    // lingering request can never hit an invalidated session (which throws NSGenericException).
    if ownsSession { session.invalidateAndCancel() }
  }

  /**
   * Stops accepting new requests and cancels every in-flight request started through this client.
   * Any owned `URLSession` is invalidated in `deinit` once no caller can still reach it.
   */
  public func cancelAll() {
    let active = state.withLock { state -> [ActiveRequest] in
      state.closed = true
      let current = Array(state.activeTasks.values)
      state.activeTasks.removeAll()
      return current
    }
    for request in active {
      request.task.cancel()
      request.gate.resume(throwing: APIError.cancelled)
    }
  }

  /**
   * Returns a client for revoking only the departing account's session over an independent
   * `URLSession`, snapshotting the current token and dropping `onUnauthorized`. Returns `nil`
   * when there is no token to revoke.
   */
  public func logoutClient(session: URLSession = APIClient.defaultSession) -> APIClient? {
    guard let snapshotToken = token(), !snapshotToken.isEmpty else { return nil }
    return APIClient(baseURL: baseURL, token: { snapshotToken }, session: session, client: client)
  }

  private var isClosed: Bool { state.withLock { $0.closed } }

  private func finishTask(_ id: UUID) {
    _ = state.withLock { $0.activeTasks.removeValue(forKey: id) }
  }

  private func cancelTask(_ id: UUID) {
    let active = state.withLock { $0.activeTasks.removeValue(forKey: id) }
    active?.task.cancel()
    active?.gate.resume(throwing: APIError.cancelled)
  }

  private func perform(_ request: URLRequest) async throws -> (Data, URLResponse) {
    let id = UUID()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let gate = RequestGate(continuation)
        withExtendedLifetime(self) {
          let shouldStart = state.withLock { state -> Bool in
            !state.closed && !Task.isCancelled
          }
          guard shouldStart else {
            gate.resume(throwing: APIError.cancelled)
            return
          }
          let task = session.dataTask(with: request) { [weak self] data, response, error in
            self?.finishTask(id)
            if let error {
              gate.resume(throwing: error)
            } else if let response {
              gate.resume(returning: (data ?? Data(), response))
            } else {
              gate.resume(throwing: APIError.network())
            }
          }
          let registered = state.withLock { state -> Bool in
            guard !state.closed, !Task.isCancelled else { return false }
            state.activeTasks[id] = ActiveRequest(task: task, gate: gate)
            return true
          }
          guard registered else {
            task.cancel()
            gate.resume(throwing: APIError.cancelled)
            return
          }
          task.resume()
        }
      }
    } onCancel: {
      cancelTask(id)
    }
  }

  public static func makeSession(onCellular: (@Sendable (Bool) -> Void)? = nil) -> URLSession {
    let configuration = URLSessionConfiguration.default
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.timeoutIntervalForRequest = 30
    configuration.timeoutIntervalForResource = 120
    configuration.waitsForConnectivity = false
    let delegate = onCellular.map(NetworkMetricsDelegate.init(onCellular:))
    return URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
  }

  public static let defaultSession: URLSession = makeSession()

  /// Sends the request and decodes the answer.
  public func call<T>(_ endpoint: Endpoint<T>) async throws -> T {
    try decode(T.self, from: try await data(endpoint))
  }

  /// Sends the request and returns the answer's bytes (for the response cache).
  public func data<T>(_ endpoint: Endpoint<T>) async throws -> Data {
    let response = try await response(endpoint, ifNoneMatch: nil)
    return response.data
  }

  struct Response: Sendable {
    let data: Data
    let etag: String?
    let notModified: Bool
  }

  func response<T>(_ endpoint: Endpoint<T>, ifNoneMatch etag: String?) async throws -> Response {
    guard !isClosed else { throw APIError.cancelled }
    let token = self.token()
    var request = URLRequest(url: url(endpoint))
    request.httpMethod = endpoint.method
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("1", forHTTPHeaderField: "X-Squirmy-Request")
    request.setValue(client, forHTTPHeaderField: "X-Squirmy-Client")
    if let etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body = endpoint.body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = body
    }
    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await perform(request)
    } catch {
      throw error.asAPIError
    }
    guard !isClosed else { throw APIError.cancelled }
    guard let http = response as? HTTPURLResponse else { throw APIError.network() }
    let rawValidator = http.value(forHTTPHeaderField: "ETag")
    let validator = rawValidator?.isEmpty == false ? rawValidator : nil
    if http.statusCode == 304, etag != nil { return Response(data: data, etag: validator ?? etag, notModified: true) }
    guard (200..<300).contains(http.statusCode) else {
      let error = Self.error(status: http.statusCode, data: data)
      if token != nil && error.isUnauthorized && !isClosed { onUnauthorized() }
      throw error
    }
    return Response(data: data, etag: validator, notModified: false)
  }

  @concurrent func decodeResponse<T: Decodable & Sendable>(_ type: T.Type, from data: Data) async throws -> T {
    try decode(type, from: data)
  }

  public func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
    do {
      // An empty 2xx body (a 204) reads as `{}`.
      return try SquirmyJSON.decoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
    } catch {
      throw error.asAPIError
    }
  }

  public func url<T>(_ endpoint: Endpoint<T>) -> URL {
    guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { return baseURL }
    var root = components.percentEncodedPath
    while root.hasSuffix("/") { root.removeLast() }
    components.percentEncodedPath = root + "/api/v1" + endpoint.path
    components.queryItems = endpoint.query.isEmpty ? nil : endpoint.query
    // `+` is a space to the server's query parser.
    components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    return components.url ?? baseURL
  }

  /// `/api/v1/art/:id/:size.jpg` for the smallest rendition at least `pixels` wide. Needs no token.
  public func artworkURL(_ artwork: Artwork?, pixels: Int) -> URL? {
    makeArtworkURL(base: baseURL, artwork, pixels: pixels)
  }

  /// The playable URL of a descriptor.
  public func streamURL(_ descriptor: PlaybackDescriptor) -> URL? {
    resolveStreamURL(base: baseURL, descriptor.url)
  }

  static func error(status: Int, data: Data) -> APIError {
    struct Body: Decodable {
      struct Inner: Decodable {
        var code: String
        var message: String
        var details: JSONValue?
      }
      var error: Inner
    }
    if let body = try? JSONDecoder().decode(Body.self, from: data) {
      return APIError(status: status, code: body.error.code, message: body.error.message, details: body.error.details)
    }
    return APIError(status: status, code: "http_\(status)", message: HTTPURLResponse.localizedString(forStatusCode: status))
  }
}

/// The smallest served artwork size at least `pixels` wide.
/// JPEG renditions: watchOS has no WebP decoder (ImageIO there lists JPEG, HEIC and JPEG XL but
/// not WebP), so the watch asks for `.jpg`, which the server renders on demand like `.webp`.
public func makeArtworkURL(base: URL, _ artwork: Artwork?, pixels: Int) -> URL? {
  guard let artwork else { return nil }
  let size = artSizes.first { $0 >= pixels } ?? artSizes.last!
  guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
  var root = components.percentEncodedPath
  while root.hasSuffix("/") { root.removeLast() }
  components.percentEncodedPath = "\(root)/api/v1/art/\(segment(artwork.id))/\(size).jpg"
  components.query = nil
  components.fragment = nil
  return components.url
}

extension APIError {
  /// The challenge of a `two_factor_required` login, which `loginTwoFactor` answers.
  public var twoFactorChallenge: String? {
    guard code == "two_factor_required" else { return nil }
    return details?["challenge"]?.string
  }
}
