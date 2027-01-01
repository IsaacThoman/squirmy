import UIKit

/// Accessed on the main queue by the engine's status delivery and visualizer views.
@MainActor
final class ScreenAwake: NSObject {
  static let shared = ScreenAwake()
  private var timer = PlaybackIdleTimer()

  private override init() {
    super.init()
    timer.active = UIApplication.shared.applicationState == .active
    for name in [UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(activityChanged(_:)), name: name, object: nil)
    }
  }

  @objc private func activityChanged(_ notification: Notification) {
    timer.active = notification.name == UIApplication.didBecomeActiveNotification
    apply()
  }

  #if os(tvOS)
  func setPlaying(_ playing: Bool) {
    guard playing != timer.playing else { return }
    timer.playing = playing
    apply()
  }
  #endif

  func visualizerChanged(awake: Bool) {
    timer.visualizers += awake ? 1 : -1
    apply()
  }

  private func apply() {
    let app = UIApplication.shared
    if let disabled = timer.update(currentlyDisabled: app.isIdleTimerDisabled) {
      app.isIdleTimerDisabled = disabled
    }
  }
}
