import Foundation

/// A timer that can be cancelled. Cancelling twice, or after it fired, does nothing.
@MainActor
public protocol Cancellable: AnyObject {
  func cancel()
}

/**
 * Time and timers for the main-actor parts of the kit (the session and socket clients), so
 * tests can drive them with a manual clock. Times are epoch milliseconds.
 */
@MainActor
public protocol Scheduler: AnyObject {
  /// The local clock, epoch milliseconds.
  func now() -> Double
  @discardableResult func after(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable
  @discardableResult func every(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable
}

/// The real clock and `Task.sleep`.
@MainActor
public final class SystemScheduler: Scheduler {
  public static let shared = SystemScheduler()

  public init() {}

  public func now() -> Double { Date().timeIntervalSince1970 * 1000 }

  @discardableResult
  public func after(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    // The task holds the timer, so a timer whose handle is dropped still fires (a fire-and-forget retry).
    let timer = TaskTimer()
    let ns = Self.clampedNanoseconds(ms, minimum: 0)
    timer.task = Task { @MainActor in
      defer { timer.task = nil }
      try? await Task.sleep(nanoseconds: ns)
      guard !timer.cancelled, !Task.isCancelled else { return }
      action()
    }
    return timer
  }

  @discardableResult
  public func every(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    let timer = TaskTimer()
    let ns = Self.clampedNanoseconds(ms, minimum: 1)
    // A repeating timer lives as long as its handle: drop the handle and it stops.
    timer.task = Task { @MainActor [weak timer] in
      while true {
        try? await Task.sleep(nanoseconds: ns)
        guard let timer, !timer.cancelled, !Task.isCancelled else { return }
        action()
      }
    }
    return timer
  }

  private static func clampedNanoseconds(_ ms: Double, minimum: Double) -> UInt64 {
    let ceiling = UInt64.max / 2
    guard ms.isFinite else { return ms == .infinity ? ceiling : UInt64(minimum * 1_000_000) }
    let ns = max(minimum, ms) * 1_000_000
    return ns >= Double(ceiling) ? ceiling : UInt64(ns)
  }
}

@MainActor
final class TaskTimer: Cancellable {
  var task: Task<Void, Never>?
  var cancelled = false

  isolated deinit {
    cancelled = true
    task?.cancel()
    task = nil
  }

  func cancel() {
    cancelled = true
    task?.cancel()
    task = nil
  }
}

/// A clock tests move by hand. Timers fire in time order as it advances.
@MainActor
public final class ManualScheduler: Scheduler {
  private final class Timer: Cancellable {
    let id: Int
    var due: Double
    let interval: Double?
    let action: @MainActor () -> Void
    var cancelled = false

    init(id: Int, due: Double, interval: Double?, action: @escaping @MainActor () -> Void) {
      self.id = id
      self.due = due
      self.interval = interval
      self.action = action
    }

    func cancel() { cancelled = true }
  }

  public private(set) var time: Double
  private var timers: [Timer] = []
  private var serial = 0

  public init(time: Double = 1_000_000) {
    self.time = time
  }

  public func now() -> Double { time }

  @discardableResult
  public func after(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    add(due: time + max(0, ms), interval: nil, action)
  }

  @discardableResult
  public func every(_ ms: Double, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    add(due: time + max(1, ms), interval: max(1, ms), action)
  }

  private func add(due: Double, interval: Double?, _ action: @escaping @MainActor () -> Void) -> Cancellable {
    serial += 1
    let timer = Timer(id: serial, due: due, interval: interval, action: action)
    timers.append(timer)
    return timer
  }

  /// Moves the clock forward, firing every timer that comes due on the way, in order.
  public func advance(_ ms: Double) {
    guard ms.isFinite, ms >= 0 else { return }
    let end = time + ms
    while true {
      timers.removeAll(where: \.cancelled)
      guard let next = timers.filter({ $0.due <= end }).min(by: { ($0.due, $0.id) < ($1.due, $1.id) }) else { break }
      time = max(time, next.due)
      if let interval = next.interval {
        next.due += interval
      } else {
        next.cancelled = true
      }
      next.action()
    }
    time = end
  }
}

/// A FIFO with amortized constant-time pops. Compact occasionally to release consumed storage.
struct FIFO<Element> {
  private var elements: [Element] = []
  private var head = 0
  var count: Int { elements.count - head }
  var first: Element? { head < elements.count ? elements[head] : nil }
  var remaining: ArraySlice<Element> { elements[head...] }

  mutating func append(_ value: Element) { elements.append(value) }

  @discardableResult mutating func pop() -> Element? {
    guard let value = first else { return nil }
    head += 1
    if head == elements.count || (head >= 64 && head >= elements.count / 2) {
      elements.removeFirst(head)
      head = 0
    }
    return value
  }
}
