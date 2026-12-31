import Darwin
import ExpoModulesCore
import QuartzCore
import UIKit

/**
 * Instruments for bench builds (`SQUIRMY_APP_VARIANT=bench` or `EXPO_PUBLIC_SQUIRMY_BENCH=1`).
 * `app.config.js` excludes this pod from other iOS builds; nothing here runs until JavaScript asks.
 */
@_silgen_name("SquirmyBenchConstructorTimestampMs")
private func squirmyBenchConstructorTimestampMs() -> Double

public class BenchAppDelegate: ExpoAppDelegateSubscriber {
  static var didFinishLaunchingAt: Double = 0

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    if Self.didFinishLaunchingAt == 0 {
      Self.didFinishLaunchingAt = Date().timeIntervalSince1970 * 1000
    }
    return true
  }
}

public class BenchModule: Module {
  private static var moduleCreateAt: Double = 0

  public func definition() -> ModuleDefinition {
    Name("SquirmyBench")

    OnCreate {
      if Self.moduleCreateAt == 0 {
        Self.moduleCreateAt = Date().timeIntervalSince1970 * 1000
      }
    }

    /** The launch environment's `SQUIRMY_BENCH_*` variables (`SIMCTL_CHILD_…` on a simulator, `devicectl --environment-variables` on a phone, or `SQUIRMY_BENCH_*=value` launch args). */
    Function("environment") { () -> [String: String] in
      var env = ProcessInfo.processInfo.environment.filter { $0.key.hasPrefix("SQUIRMY_BENCH_") }
      for arg in ProcessInfo.processInfo.arguments {
        guard arg.hasPrefix("SQUIRMY_BENCH_"), let eq = arg.firstIndex(of: "=") else { continue }
        let key = String(arg[..<eq])
        if env[key] == nil {
          env[key] = String(arg[arg.index(after: eq)...])
        }
      }
      return env
    }

    /** Native launch timestamps in milliseconds since 1970. */
    Function("launchMarks") { () -> [String: Double] in
      [
        "dyldConstructorAt": squirmyBenchConstructorTimestampMs(),
        "didFinishLaunchingAt": BenchAppDelegate.didFinishLaunchingAt,
        "moduleCreateAt": Self.moduleCreateAt,
      ]
    }

    /** When the process started, in milliseconds since 1970: launch time counts from here. */
    Function("processStart") { () -> Double in
      var info = kinfo_proc()
      var size = MemoryLayout<kinfo_proc>.stride
      var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
      guard sysctl(&name, 4, &info, &size, nil, 0) == 0 else { return 0 }
      let start = info.kp_proc.p_starttime
      return Double(start.tv_sec) * 1000 + Double(start.tv_usec) / 1000
    }

    /**
     * What the results were measured on: the model, the screen, its fastest refresh rate, and
     * what makes a phone slower than usual (heat, Low Power Mode). Read at the start and end of
     * each scenario, as heat builds up over a run.
     */
    Function("device") { () -> [String: Any] in
      var system = utsname()
      uname(&system)
      let model = withUnsafeBytes(of: system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
      let screen = UIScreen.main
      var info: [String: Any] = [
        "model": ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? model,
        "simulator": ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] != nil,
        "screen": ["width": screen.bounds.width, "height": screen.bounds.height, "scale": screen.scale],
        "maxFps": screen.maximumFramesPerSecond,
        "thermal": thermalStateName(ProcessInfo.processInfo.thermalState),
      ]
      #if os(iOS)
      info["lowPower"] = ProcessInfo.processInfo.isLowPowerModeEnabled
      #endif
      return info
    }

    /** Starts the frame monitor and the image counter. Nothing runs before this call. */
    Function("start") {
      FrameMonitor.shared.start()
      ImageCounter.shared.observe()
    }

    /** Starts a new window: the counts below are from here on. */
    Function("resetFrames") {
      FrameMonitor.shared.reset()
    }

    Function("readFrames") { () -> [String: Any] in
      FrameMonitor.shared.read()
    }

    /** The main thread's latest frames (up to 10 s of them), in `mediaTime()` milliseconds. */
    Function("recentFrames") { () -> [Double] in
      FrameMonitor.shared.recent()
    }

    /** `CACurrentMediaTime()` in milliseconds: the clock of `recentFrames()`. */
    Function("mediaTime") { () -> Double in
      CACurrentMediaTime() * 1000
    }

    /** Milliseconds of CPU the main thread, this (JavaScript) thread and the whole process have used. */
    Function("cpuTimes") { () -> [String: Double] in
      let js = mach_thread_self()
      defer { mach_port_deallocate(mach_task_self_, js) }
      var usage = rusage()
      getrusage(RUSAGE_SELF, &usage)
      let process = milliseconds(usage.ru_utime) + milliseconds(usage.ru_stime)
      return ["mainMs": mainThread == 0 ? -1 : threadCpuMs(mainThread), "jsMs": threadCpuMs(js), "processMs": process]
    }

    /** The footprint Xcode's memory gauge and the jetsam limit use, in bytes. */
    Function("memory") { () -> Double in
      var info = task_vm_info_data_t()
      var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
      let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
      }
      return result == KERN_SUCCESS ? Double(info.phys_footprint) : 0
    }

    /** Images expo-image (SDWebImage) downloaded since the last reset, and when the first finished. */
    Function("readImages") { () -> [String: Any] in
      ImageCounter.shared.read()
    }

    Function("resetImages") {
      ImageCounter.shared.reset()
    }

    /** Writes `contents` to `Documents/bench/<path>` and returns the absolute path. */
    Function("writeFile") { (relativePath: String, contents: String) throws -> String in
      let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      let url = documents.appendingPathComponent("bench").appendingPathComponent(relativePath)
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try contents.write(to: url, atomically: true, encoding: .utf8)
      return url.path
    }
  }
}

private func thermalStateName(_ state: ProcessInfo.ThermalState) -> String {
  switch state {
  case .nominal: return "nominal"
  case .fair: return "fair"
  case .serious: return "serious"
  case .critical: return "critical"
  @unknown default: return "unknown"
  }
}

/** The main thread's port, taken on the main thread when the monitors start. */
private var mainThread: thread_act_t = 0

private func milliseconds(_ time: timeval) -> Double {
  Double(time.tv_sec) * 1000 + Double(time.tv_usec) / 1000
}

private func threadCpuMs(_ thread: thread_act_t) -> Double {
  var info = thread_basic_info()
  var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<integer_t>.size)
  let result = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { thread_info(thread, thread_flavor_t(THREAD_BASIC_INFO), $0, &count) }
  }
  guard result == KERN_SUCCESS else { return -1 }
  return Double(info.user_time.seconds + info.system_time.seconds) * 1000
    + Double(info.user_time.microseconds + info.system_time.microseconds) / 1000
}

/**
 * A display link on the main run loop (in common modes, so it keeps ticking while a scroll view
 * tracks a finger). The time between its callbacks is how long the main thread took to come back
 * for the next frame: a long interval is a hitch the user saw.
 */
private final class FrameMonitor: NSObject {
  static let shared = FrameMonitor()

  private var link: CADisplayLink?
  private let lock = NSLock()
  private var last: CFTimeInterval = 0
  private var windowStart: CFTimeInterval = 0
  private var intervals: [Double] = []
  private var expected: [Double] = []
  private var stamps = [Double](repeating: 0, count: 1200)
  private var stampCount = 0
  /**
   * The window's first view controller transition (a push, a sheet): the first frame on which
   * one was under way, the first frame after it ended, and its worst frame interval. A push's
   * transition starts once the new screen is mounted, so its first frame is the first the user
   * sees move after a tap.
   */
  private var transitionStart: CFTimeInterval = 0
  private var transitionEnd: CFTimeInterval = 0
  private var transitionWorst: Double = 0

  func start() {
    DispatchQueue.main.async {
      guard self.link == nil else { return }
      mainThread = mach_thread_self()
      let link = CADisplayLink(target: self, selector: #selector(self.tick(_:)))
      // At the display's fastest rate (120 Hz on ProMotion), always: left to itself the link
      // follows what the screen shows (down to 10 Hz when still), and a late frame at 120 Hz
      // (8.3 ms) would hide inside a slow interval.
      let fastest = Float(UIScreen.main.maximumFramesPerSecond)
      link.preferredFrameRateRange = CAFrameRateRange(minimum: fastest, maximum: fastest, preferred: fastest)
      link.add(to: .main, forMode: .common)
      self.link = link
    }
  }

  func reset() {
    lock.lock()
    intervals.removeAll(keepingCapacity: true)
    expected.removeAll(keepingCapacity: true)
    windowStart = CACurrentMediaTime()
    transitionStart = 0
    transitionEnd = 0
    transitionWorst = 0
    lock.unlock()
  }

  /** Whether a view controller transition is under way in the key window: a few dozen controllers to look through. */
  private func transitionUnderWay() -> Bool {
    for scene in UIApplication.shared.connectedScenes {
      guard let scene = scene as? UIWindowScene else { continue }
      for window in scene.windows where window.isKeyWindow {
        if inTransition(window.rootViewController) { return true }
      }
    }
    return false
  }

  private func inTransition(_ controller: UIViewController?) -> Bool {
    guard let controller else { return false }
    if let navigation = controller as? UINavigationController, navigation.transitionCoordinator != nil { return true }
    if controller.children.contains(where: { inTransition($0) }) { return true }
    if let presented = controller.presentedViewController, presented.presentingViewController === controller {
      return presented.transitionCoordinator != nil || inTransition(presented)
    }
    return false
  }

  @objc private func tick(_ link: CADisplayLink) {
    let now = link.timestamp
    let duration = link.targetTimestamp - link.timestamp
    // Only until the window's first transition has ended: after that the walk is not needed.
    let watching = windowStart > 0 && transitionEnd == 0
    let moving = watching && transitionUnderWay()
    lock.lock()
    if watching && now > windowStart {
      if moving && transitionStart == 0 {
        transitionStart = now
      } else if moving && last > 0 {
        transitionWorst = max(transitionWorst, (now - last) * 1000)
      } else if !moving && transitionStart > 0 {
        transitionEnd = now
      }
    }
    stamps[stampCount % stamps.count] = now * 1000
    stampCount += 1
    if last > 0 && now > windowStart {
      intervals.append((now - last) * 1000)
      expected.append(duration * 1000)
    }
    last = now
    lock.unlock()
  }

  func recent() -> [Double] {
    lock.lock(); defer { lock.unlock() }
    let count = min(stampCount, stamps.count)
    return (0..<count).map { stamps[(stampCount - count + $0) % stamps.count] }
  }

  func read() -> [String: Any] {
    lock.lock()
    let values = intervals
    let targets = expected
    let start = windowStart
    let transition: [String: Double] = transitionStart > 0 ? [
      "startAt": transitionStart * 1000, "endAt": transitionEnd * 1000, "worstMs": transitionWorst,
    ] : [:]
    lock.unlock()
    let elapsed = (CACurrentMediaTime() - start) * 1000
    guard !values.isEmpty else { return ["frames": 0, "elapsedMs": elapsed, "transition": transition] }
    let frame = targets.sorted()[targets.count / 2]
    var hitches = 0
    var hitchMs = 0.0
    // Buckets in multiples of the frame: on time, one frame late, 2-3, 4-7, 8-15, 16 and more.
    var histogram = [0, 0, 0, 0, 0, 0]
    for value in values {
      let late = value / frame
      if value > frame * 1.5 {
        hitches += 1
        hitchMs += value - frame
      }
      switch late {
      case ..<1.5: histogram[0] += 1
      case ..<2.5: histogram[1] += 1
      case ..<4.5: histogram[2] += 1
      case ..<8.5: histogram[3] += 1
      case ..<16.5: histogram[4] += 1
      default: histogram[5] += 1
      }
    }
    let sorted = values.sorted()
    let total = values.reduce(0, +)
    return [
      "frames": values.count,
      "elapsedMs": elapsed,
      "measuredMs": total,
      "frameMs": frame,
      "hitches": hitches,
      "hitchMs": hitchMs,
      "hitchRatio": total > 0 ? hitchMs / (total / 1000) : 0,
      "worstMs": sorted.last ?? 0,
      "p95Ms": sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))],
      "p99Ms": sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.99))],
      "histogram": histogram,
      "transition": transition,
    ]
  }
}

/** Counts SDWebImage's downloads (expo-image loads through it) by its notifications. */
private final class ImageCounter {
  static let shared = ImageCounter()
  private let lock = NSLock()
  private var started = 0
  private var finished = 0
  private var firstFinishedAt: Double = 0
  private var observing = false

  func observe() {
    guard !observing else { return }
    observing = true
    let center = NotificationCenter.default
    center.addObserver(forName: Notification.Name("SDWebImageDownloadStartNotification"), object: nil, queue: nil) { [weak self] _ in
      guard let self else { return }
      self.lock.lock(); self.started += 1; self.lock.unlock()
    }
    center.addObserver(forName: Notification.Name("SDWebImageDownloadFinishNotification"), object: nil, queue: nil) { [weak self] _ in
      guard let self else { return }
      self.lock.lock()
      self.finished += 1
      if self.firstFinishedAt == 0 { self.firstFinishedAt = Date().timeIntervalSince1970 * 1000 }
      self.lock.unlock()
    }
  }

  func reset() {
    lock.lock(); started = 0; finished = 0; firstFinishedAt = 0; lock.unlock()
  }

  func read() -> [String: Any] {
    lock.lock(); defer { lock.unlock() }
    return ["started": started, "finished": finished, "firstFinishedAt": firstFinishedAt]
  }
}
