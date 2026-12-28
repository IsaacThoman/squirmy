import ExpoModulesCore
import Foundation

/**
 WebSockets for the app's socket.io connection. React Native's own WebSocket module runs on the
 main queue, so every message, and the connection itself, waits while the main thread lays out
 or mounts views: a play or pause from another device lands only after a busy frame. These run
 on `URLSessionWebSocketTask` with their own serial delegate queue, and their events go straight
 to the JavaScript thread.

 JavaScript names each socket with a number (`id`); events carry it back.
 */
public final class WebSocketModule: Module {
  private let sockets = WebSockets()

  public func definition() -> ModuleDefinition {
    Name("SquirmyWebSocket")

    Events("open", "message", "error", "close")

    OnCreate {
      sockets.emit = { [weak self] event, body in self?.sendEvent(event, body) }
    }

    OnDestroy {
      sockets.closeAll()
    }

    Function("connect") { (id: Int, url: URL, protocols: [String], headers: [String: String]) in
      sockets.connect(id: id, url: url, protocols: protocols, headers: headers)
    }

    Function("send") { (id: Int, text: String) in
      sockets.send(id: id, message: .string(text))
    }

    Function("sendBinary") { (id: Int, base64: String) in
      guard let data = Data(base64Encoded: base64) else { return }
      sockets.send(id: id, message: .data(data))
    }

    Function("close") { (id: Int, code: Int, reason: String) in
      sockets.close(id: id, code: code, reason: reason)
    }
  }
}

/// The open sockets, by id. Calls come from the JavaScript thread, delegate callbacks from `queue`.
final class WebSockets: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  var emit: ((String, [String: Any?]) -> Void)?

  /// One serial queue for every socket's callbacks, so each socket's events keep their order.
  private let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.name = "squirmy.websocket"
    queue.maxConcurrentOperationCount = 1
    queue.qualityOfService = .userInitiated
    return queue
  }()
  private lazy var session = URLSession(configuration: .default, delegate: self, delegateQueue: queue)
  private let lock = NSLock()
  private var tasks: [Int: URLSessionWebSocketTask] = [:]
  /// Sockets this side asked to close, with the code it asked for.
  private var closing: [Int: Int] = [:]

  /// The server sends the whole queue in one message when it changes a lot: a few megabytes for a long one.
  private static let maximumMessageSize = 64 * 1024 * 1024

  func connect(id: Int, url: URL, protocols: [String], headers: [String: String]) {
    var request = URLRequest(url: url)
    for (name, value) in headers {
      request.setValue(value, forHTTPHeaderField: name)
    }
    if !protocols.isEmpty {
      request.setValue(protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol")
    }
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = Self.maximumMessageSize
    task.taskDescription = String(id)
    lock.withLock { tasks[id] = task }
    task.resume()
    receive(on: task, id: id)
  }

  func send(id: Int, message: URLSessionWebSocketTask.Message) {
    guard let task = lock.withLock({ tasks[id] }) else { return }
    task.send(message) { [weak self] error in
      guard let self, let error else { return }
      let isClosing = self.lock.withLock { self.closing[id] != nil }
      if !isClosing {
        // A failed send means the connection failed; the task's completion closes the socket.
        self.emit?("error", ["id": id, "message": error.localizedDescription])
      }
    }
  }

  func close(id: Int, code: Int, reason: String) {
    guard let task = lock.withLock({ () -> URLSessionWebSocketTask? in
      guard let task = tasks[id] else { return nil }
      closing[id] = code
      return task
    }) else { return }
    task.cancel(with: URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure, reason: reason.data(using: .utf8))
  }

  func closeAll() {
    session.invalidateAndCancel()
    lock.withLock {
      tasks.removeAll()
      closing.removeAll()
    }
  }

  private func receive(on task: URLSessionWebSocketTask, id: Int) {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(.string(let text)):
        emit?("message", ["id": id, "data": text])
      case .success(.data(let data)):
        emit?("message", ["id": id, "binary": data.base64EncodedString()])
      case .success:
        break
      case .failure:
        // How it ended comes from the delegate.
        return
      }
      receive(on: task, id: id)
    }
  }

  /// Forgets the socket and says it closed, once.
  private func finish(_ task: URLSessionTask, code: Int, reason: String, clean: Bool) {
    guard let id = task.taskDescription.flatMap(Int.init) else { return }
    let known = lock.withLock { () -> Bool in
      closing.removeValue(forKey: id)
      return tasks.removeValue(forKey: id) != nil
    }
    if known { emit?("close", ["id": id, "code": code, "reason": reason, "clean": clean]) }
  }

  // MARK: URLSessionWebSocketDelegate

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    guard let id = webSocketTask.taskDescription.flatMap(Int.init) else { return }
    emit?("open", ["id": id, "protocol": `protocol` ?? ""])
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    finish(webSocketTask, code: closeCode.rawValue, reason: reason.flatMap { String(data: $0, encoding: .utf8) } ?? "", clean: true)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let id = task.taskDescription.flatMap(Int.init) else { return }
    let requested = lock.withLock { closing[id] }
    if let requested {
      // Closed from this side: the cancellation is the close it asked for.
      return finish(task, code: requested, reason: "", clean: true)
    }
    if let error {
      emit?("error", ["id": id, "message": error.localizedDescription])
      return finish(task, code: 1006, reason: error.localizedDescription, clean: false)
    }
    finish(task, code: 1005, reason: "", clean: true)
  }
}
