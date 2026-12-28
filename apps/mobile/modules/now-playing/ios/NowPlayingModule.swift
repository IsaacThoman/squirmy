import AVFoundation
import AVKit
import ExpoModulesCore
import ImageIO
import MediaPlayer
import UIKit

struct NowPlayingItem: Record {
  @Field var title: String = ""
  @Field var artist: String?
  @Field var album: String?
  @Field var artworkUrl: URL?
  @Field var durationMs: Double = 0
}

/** Where the route picker's popover points: the button that opened it, in window coordinates. */
struct RoutePickerAnchor: Record {
  @Field var x: Double = 0
  @Field var y: Double = 0
  @Field var width: Double = 0
  @Field var height: Double = 0
}

#if os(tvOS)
/** Sending an action can succeed without opening anything. Wait for AVKit to confirm presentation. */
private final class RoutePickerDelegate: NSObject, AVRoutePickerViewDelegate {
  private var pending: Promise?

  func expectPresentation(of picker: AVRoutePickerView, promise: Promise) {
    pending = promise
    picker.delegate = self
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      guard let self, picker.delegate === self, let pending = self.pending else { return }
      self.pending = nil
      picker.delegate = nil
      picker.removeFromSuperview()
      pending.reject("ERR_ROUTE_PICKER", "The system audio picker did not open.")
    }
  }

  func routePickerViewWillBeginPresentingRoutes(_ routePickerView: AVRoutePickerView) {
    pending?.resolve()
    pending = nil
  }

  func routePickerViewDidEndPresentingRoutes(_ routePickerView: AVRoutePickerView) {
    pending?.resolve()
    pending = nil
    routePickerView.delegate = nil
    routePickerView.removeFromSuperview()
  }
}
#endif

/** The heart on the lock screen: whether the current track can be saved, and whether it is. */
struct Favorite {
  var available = false
  var active = false
  var label = ""
}

/**
 * Shows what is playing on the lock screen and in Control Center, and forwards their
 * buttons to JavaScript as `onRemoteCommand` events instead of acting on a player, so the
 * app can turn them into session commands (and the star into the heart). Also forwards what the audio session reports:
 * `onInterruption` (a call or Siri began, or ended and may resume) and `onRouteChange`
 * (headphones unplugged), which the player could only guess at from its own state.
 */
public class NowPlayingModule: Module {
  private var carPlayConnected = false
  private var idlePlayTarget: Any?
  private var idleToggleTarget: Any?
  private var targets: [(command: MPRemoteCommand, target: Any)] = []
  private var artworkUrl: URL?
  private var artworkLoadingUrl: URL?
  private var artwork: MPMediaItemArtwork?
  private var artworkTask: URLSessionDataTask?
  private var currentItemKey: String?
  // External artwork URLs may contain a Subsonic API key. Keep them out of the shared disk cache.
  // Created lazily so cold launch does not allocate a URLSession until artwork is fetched.
  private var _artworkSession: URLSession?
  private var artworkSession: URLSession {
    if let session = _artworkSession { return session }
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 12
    config.timeoutIntervalForResource = 15
    let session = URLSession(configuration: config)
    _artworkSession = session
    return session
  }
  private var artworkRequestId = 0
  private var lastClockElapsed: Double?
  private var lastClockRate: Double?
  private var lastClockAt: CFAbsoluteTime = 0
  private var observers: [NSObjectProtocol] = []
  private var favorite = Favorite()
  /** The system output picker, kept invisible in the view on top, whose button `showRoutePicker` presses. */
  private weak var routePicker: AVRoutePickerView?
  #if os(tvOS)
  private let routePickerDelegate = RoutePickerDelegate()
  #endif
  private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

  public func definition() -> ModuleDefinition {
    Name("SquirmyNowPlaying")

    Events("onRemoteCommand", "onInterruption", "onRouteChange")

    OnCreate {
      let center = NotificationCenter.default
      // Observe with `object: nil` instead of calling `AVAudioSession.sharedInstance()` here:
      // touching AVAudioSession synchronously during module registration stalls cold launch on CoreAudio XPC.
      self.observers = [
        center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
          self?.interruption(note)
        },
        center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
          self?.routeChange(note)
        },
        // The native audio engine's clock (modules/audio-engine), whenever it changes other than
        // by playing on: the lock screen's elapsed time is right without waiting for JavaScript.
        center.addObserver(forName: Notification.Name("SquirmyAudioClockDidChange"), object: nil, queue: .main) { [weak self] note in
          guard let self,
                let elapsed = note.userInfo?["elapsed"] as? Double, let rate = note.userInfo?["rate"] as? Double,
                var info = MPNowPlayingInfoCenter.default().nowPlayingInfo else {
            return
          }
          let now = CFAbsoluteTimeGetCurrent()
          if let lastRate = self.lastClockRate, let lastElapsed = self.lastClockElapsed, lastRate == rate {
            let projected = lastElapsed + lastRate * max(0, now - self.lastClockAt)
            if abs(projected - elapsed) < 0.25 { return }
          }
          self.lastClockElapsed = elapsed
          self.lastClockRate = rate
          self.lastClockAt = now
          info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
          info[MPNowPlayingInfoPropertyPlaybackRate] = rate
          MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        },
      ]
    }

    #if os(iOS)
    View(SliderBarView.self) {
      Prop("value") { (view: SliderBarView, value: Double) in
        view.value = Float(min(1, max(0, value)))
      }
      Prop("held") { (view: SliderBarView, held: Double) in
        view.held = held < 0 ? nil : Float(min(1, max(0, held)))
      }
      Prop("clock") { (view: SliderBarView, clock: PlaybackClockProp?) in
        view.clock = clock?.clock
      }
      Prop("running") { (view: SliderBarView, running: Bool?) in
        view.running = running ?? true
      }
      Prop("stretch") { (view: SliderBarView, stretch: Double) in
        view.stretch = CGFloat(stretch)
      }
      Prop("active") { (view: SliderBarView, active: Bool) in
        view.active = active
      }
      Prop("tint") { (view: SliderBarView, color: UIColor?) in
        view.tint = color
      }
      Prop("trackTint") { (view: SliderBarView, color: UIColor?) in
        view.trackTint = color
      }
    }
    #endif

    // Squirmy's device list chooses which device plays; this chooses where this phone's own
    // sound goes: AirPlay, Bluetooth or the speaker. The system's picker opens from its own
    // button, so the button is pressed for it.
    AsyncFunction("showRoutePicker") { (anchor: RoutePickerAnchor?, promise: Promise) in
      self.showRoutePicker(anchor, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("setItem") { (item: NowPlayingItem) in
      self.enableCommands()
      let itemKey = "\(item.title)\u{0}\(item.artist ?? "")\u{0}\(item.album ?? "")\u{0}\(item.durationMs)"
      let sameItem = self.currentItemKey == itemKey
      self.currentItemKey = itemKey
      var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
      if sameItem {
        // Keep the scrubber moving smoothly on metadata refreshes for the same song.
        self.projectElapsed(into: &info)
      } else {
        // Never leak the previous song's elapsed time onto a newly started song.
        self.lastClockRate = nil
        self.lastClockElapsed = nil
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = 0.0
      }
      info[MPMediaItemPropertyTitle] = item.title
      info[MPMediaItemPropertyArtist] = item.artist
      info[MPMediaItemPropertyAlbumTitle] = item.album
      info[MPMediaItemPropertyPlaybackDuration] = item.durationMs / 1000
      info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
      info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
      info[MPMediaItemPropertyArtwork] = item.artworkUrl == self.artworkUrl ? self.artwork : nil
      MPNowPlayingInfoCenter.default().nowPlayingInfo = info
      if let url = item.artworkUrl {
        if url != self.artworkUrl || (self.artwork == nil && self.artworkLoadingUrl != url) {
          self.loadArtwork(url)
        }
      } else {
        self.artworkTask?.cancel()
        self.artworkTask = nil
        self.artworkLoadingUrl = nil
        self.artworkRequestId += 1
        self.artworkUrl = nil
        self.artwork = nil
      }
    }.runOnQueue(.main)

    AsyncFunction("setPlayback") { (playing: Bool, positionMs: Double, rate: Double?) in
      let center = MPNowPlayingInfoCenter.default()
      let elapsed = positionMs / 1000
      let speed = rate.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 1.0
      let playbackRate = playing ? speed : 0.0
      let now = CFAbsoluteTimeGetCurrent()
      // Skip duplicate XPC writes when the native audio clock already pushed the same rate/position.
      if center.nowPlayingInfo != nil, let lastRate = self.lastClockRate, let lastElapsed = self.lastClockElapsed, lastRate == playbackRate {
        let projected = lastElapsed + lastRate * max(0, now - self.lastClockAt)
        if abs(projected - elapsed) < 0.25 { return }
      }
      var info = center.nowPlayingInfo ?? [:]
      info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
      info[MPNowPlayingInfoPropertyPlaybackRate] = playbackRate
      self.lastClockElapsed = elapsed
      self.lastClockRate = playbackRate
      self.lastClockAt = now
      center.nowPlayingInfo = info
    }.runOnQueue(.main)

    AsyncFunction("setQueuePosition") { (index: Int?, count: Int?) in
      let center = MPNowPlayingInfoCenter.default()
      guard var info = center.nowPlayingInfo else { return }
      if (info[MPNowPlayingInfoPropertyPlaybackQueueIndex] as? Int) == index,
         (info[MPNowPlayingInfoPropertyPlaybackQueueCount] as? Int) == count {
        return
      }
      self.projectElapsed(into: &info)
      info[MPNowPlayingInfoPropertyPlaybackQueueIndex] = index
      info[MPNowPlayingInfoPropertyPlaybackQueueCount] = count
      center.nowPlayingInfo = info
    }.runOnQueue(.main)

    AsyncFunction("setCarPlayConnected") { (connected: Bool) in
      self.carPlayConnected = connected
      self.updateIdlePlay()
    }.runOnQueue(.main)

    // Only the command's state: rewriting the now playing info here would set the elapsed
    // time back to what it was when the track was last shown.
    AsyncFunction("setFavorite") { (available: Bool, active: Bool, label: String) in
      if self.favorite.available == available && self.favorite.active == active && self.favorite.label == label { return }
      self.favorite = Favorite(available: available, active: active, label: label)
      self.applyFavorite()
    }.runOnQueue(.main)

    // Background running time while a song that should play makes no sound yet: iOS suspends a
    // backgrounded app that plays nothing, and suspended it could neither start the song nor
    // try again when it is stuck. About 30 seconds, which covers the engine's retries.
    AsyncFunction("holdBackgroundTime") { (hold: Bool) in
      if hold {
        guard self.backgroundTask == .invalid else {
          return
        }
        self.backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Squirmy loading") { [weak self] in
          self?.endBackgroundTime()
        }
      } else {
        self.endBackgroundTime()
      }
    }.runOnQueue(.main)

    // Only the local EQ uses the port UID. The route log includes just the type and name.
    Function("currentOutputs") { () -> [[String: String]] in
      AVAudioSession.sharedInstance().currentRoute.outputs.map { ["type": $0.portType.rawValue, "name": $0.portName, "uid": $0.uid] }
    }

    AsyncFunction("currentOutputsAsync") { () -> [[String: String]] in
      AVAudioSession.sharedInstance().currentRoute.outputs.map { ["type": $0.portType.rawValue, "name": $0.portName, "uid": $0.uid] }
    }.runOnQueue(DispatchQueue.global(qos: .utility))

    // Whether this system has an SF Symbol: newer ones, such as `airpods.gen4`, draw nothing on an older iOS.
    Function("hasSymbol") { (name: String) -> Bool in
      UIImage(systemName: name) != nil
    }

    #if os(iOS)
    // Resigns first responder across every window so native SwiftUI and UIKit fields (such as
    // Search's field, including iPad's floating keyboard) put the keyboard away when Now Playing opens.
    Function("dismissKeyboard") {
      DispatchQueue.main.async {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        for scene in UIApplication.shared.connectedScenes {
          guard let scene = scene as? UIWindowScene else { continue }
          for window in scene.windows {
            window.endEditing(true)
          }
        }
      }
    }
    #endif

    AsyncFunction("clear") {
      self.clear()
    }.runOnQueue(.main)

    OnDestroy {
      self._artworkSession?.invalidateAndCancel()
      self._artworkSession = nil
      self.observers.forEach { NotificationCenter.default.removeObserver($0) }
      self.observers.removeAll()
      DispatchQueue.main.async {
        self.carPlayConnected = false
        self.clear()
        self.routePicker?.removeFromSuperview()
        self.routePicker = nil
        self.endBackgroundTime()
      }
    }
  }

  private func showRoutePicker(_ anchor: RoutePickerAnchor?, promise: Promise) {
    guard let window = UIApplication.shared.connectedScenes
      .filter({ $0.activationState == .foregroundActive })
      .compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
      var top = window.rootViewController
    else {
      #if os(tvOS)
      promise.reject("ERR_ROUTE_PICKER", "No active window can present the audio picker.")
      #else
      promise.resolve()
      #endif
      return
    }
    // The picker presents from the controller its view is in, so it goes in the one on top,
    // such as the device sheet that asked for it.
    while let presented = top.presentedViewController, !presented.isBeingDismissed {
      top = presented
    }
    let host = top.view ?? window
    #if os(tvOS)
    guard routePicker?.delegate == nil else {
      promise.reject("ERR_ROUTE_PICKER", "The audio picker is already opening.")
      return
    }
    let picker = AVRoutePickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
    picker.isUserInteractionEnabled = true
    #else
    let picker = routePicker ?? AVRoutePickerView()
    // It stays over the button that opened it: the button keeps its taps and long presses.
    picker.isUserInteractionEnabled = false
    picker.frame = NowPlayingModule.routePickerFrame(anchor, in: host, window: window)
    #endif
    picker.prioritizesVideoDevices = false
    picker.alpha = 0.01
    picker.isAccessibilityElement = false
    picker.accessibilityElementsHidden = true
    if picker.superview !== host {
      picker.removeFromSuperview()
      host.addSubview(picker)
    }
    routePicker = picker
    picker.layoutIfNeeded()
    #if os(tvOS)
    guard let button = NowPlayingModule.button(in: picker) else {
      picker.removeFromSuperview()
      promise.reject("ERR_ROUTE_PICKER", "The system audio picker is unavailable.")
      return
    }
    routePickerDelegate.expectPresentation(of: picker, promise: promise)
    if button.allControlEvents.contains(.touchUpInside) && !button.allControlEvents.contains(.primaryActionTriggered) {
      button.sendActions(for: .touchUpInside)
    } else if #available(tvOS 17.4, *) {
      button.performPrimaryAction()
    } else {
      button.sendActions(for: .primaryActionTriggered)
    }
    #else
    NowPlayingModule.button(in: picker)?.sendActions(for: .touchUpInside)
    promise.resolve()
    #endif
  }

  /**
   * Over the button that asked, so the popover (iPad) points at it. Without one, low in the
   * middle, so it points somewhere sensible.
   */
  private static func routePickerFrame(_ anchor: RoutePickerAnchor?, in host: UIView, window: UIWindow) -> CGRect {
    let bounds = host.bounds
    guard let anchor, anchor.width > 0, anchor.height > 0 else {
      return CGRect(x: bounds.midX - 22, y: bounds.maxY - host.safeAreaInsets.bottom - 88, width: 44, height: 44)
    }
    let rect = host.convert(CGRect(x: anchor.x, y: anchor.y, width: anchor.width, height: anchor.height), from: window)
    // Kept on screen, should the button be partly off it.
    let width = min(rect.width, bounds.width)
    let height = min(rect.height, bounds.height)
    return CGRect(
      x: min(max(rect.minX, bounds.minX), bounds.maxX - width),
      y: min(max(rect.minY, bounds.minY), bounds.maxY - height),
      width: width,
      height: height
    )
  }

  private static func button(in view: UIView) -> UIButton? {
    for subview in view.subviews {
      if let button = subview as? UIButton, button.isEnabled { return button }
      if let button = button(in: subview) { return button }
    }
    return nil
  }

  private func interruption(_ note: Notification) {
    guard
      let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else {
      return
    }
    switch type {
    case .began:
      sendEvent("onInterruption", ["type": "began"])
    case .ended:
      let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
      sendEvent("onInterruption", ["type": "ended", "shouldResume": options.contains(.shouldResume)])
    @unknown default:
      break
    }
  }

  private func routeChange(_ note: Notification) {
    guard
      let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
      let reason = AVAudioSession.RouteChangeReason(rawValue: raw)
    else {
      return
    }
    sendEvent("onRouteChange", ["reason": reason == .oldDeviceUnavailable ? "oldDeviceUnavailable" : "other"])
  }

  private func endBackgroundTime() {
    guard backgroundTask != .invalid else {
      return
    }
    UIApplication.shared.endBackgroundTask(backgroundTask)
    backgroundTask = .invalid
  }

  private func clear() {
    for (command, target) in targets {
      command.removeTarget(target)
      command.isEnabled = false
    }
    targets.removeAll()
    favorite = Favorite()
    applyFavorite()
    artworkTask?.cancel()
    artworkTask = nil
    artworkLoadingUrl = nil
    artworkRequestId += 1
    artworkUrl = nil
    artwork = nil
    currentItemKey = nil
    lastClockRate = nil
    lastClockElapsed = nil
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    updateIdlePlay()
  }

  private func updateIdlePlay() {
    let center = MPRemoteCommandCenter.shared()
    let play = center.playCommand
    if carPlayConnected && targets.isEmpty {
      if idlePlayTarget == nil {
        idlePlayTarget = play.addTarget { [weak self] _ in
          guard let self else { return .commandFailed }
          self.sendEvent("onRemoteCommand", ["command": "play"])
          return .success
        }
        play.isEnabled = true
      }
      #if !os(tvOS)
      if idleToggleTarget == nil {
        let toggle = center.togglePlayPauseCommand
        idleToggleTarget = toggle.addTarget { [weak self] _ in
          guard let self else { return .commandFailed }
          self.sendEvent("onRemoteCommand", ["command": "togglePlayPause"])
          return .success
        }
        toggle.isEnabled = true
      }
      #endif
    } else {
      if let target = idlePlayTarget {
        play.removeTarget(target)
        idlePlayTarget = nil
        play.isEnabled = !targets.isEmpty
      }
      #if !os(tvOS)
      if let target = idleToggleTarget {
        let toggle = center.togglePlayPauseCommand
        toggle.removeTarget(target)
        idleToggleTarget = nil
        toggle.isEnabled = !targets.isEmpty
      }
      #endif
    }
  }

  private func enableCommands() {
    guard targets.isEmpty else {
      return
    }
    let center = MPRemoteCommandCenter.shared()
    forward(center.playCommand, as: "play")
    updateIdlePlay()
    forward(center.pauseCommand, as: "pause")
    #if os(tvOS)
    // The foreground app handles the Siri Remote press. System playback controls use Play and Pause.
    center.togglePlayPauseCommand.isEnabled = false
    #else
    forward(center.togglePlayPauseCommand, as: "togglePlayPause")
    #endif
    forward(center.nextTrackCommand, as: "next")
    forward(center.previousTrackCommand, as: "previous")
    forward(center.changePlaybackPositionCommand, as: "seek") { event in
      (event as? MPChangePlaybackPositionCommandEvent).map { ["positionMs": $0.positionTime * 1000] }
    }
    // The like command is the one iOS draws as a star beside the transport controls, filled
    // while active, as Apple Music's favorite. Squirmy's single heart is the library save, so
    // the star is that heart; the app works out which way a tap goes from what it shows.
    forward(center.likeCommand, as: "favorite")
    applyFavorite()
    // Next and previous take the place of the skip buttons.
    center.skipForwardCommand.isEnabled = false
    center.skipBackwardCommand.isEnabled = false
    // Squirmy has no dislike or bookmark; left enabled, iOS could offer them in their place.
    center.dislikeCommand.isEnabled = false
    center.bookmarkCommand.isEnabled = false
  }

  /** Hidden for a track that can't be saved, and while nothing is shown. */
  private func applyFavorite() {
    let like = MPRemoteCommandCenter.shared().likeCommand
    like.isEnabled = favorite.available && !targets.isEmpty
    like.isActive = favorite.active
    like.localizedTitle = favorite.label
    like.localizedShortTitle = favorite.label
  }

  private func forward(
    _ command: MPRemoteCommand,
    as name: String,
    details: @escaping (MPRemoteCommandEvent) -> [String: Any]? = { _ in [:] }
  ) {
    command.isEnabled = true
    let target = command.addTarget { [weak self] event in
      guard let self, let payload = details(event) else {
        return .commandFailed
      }
      self.sendEvent("onRemoteCommand", payload.merging(["command": name]) { _, new in new })
      return .success
    }
    targets.append((command, target))
  }

  /// Projects the last known elapsed time forward to `now` before writing `nowPlayingInfo` back,
  /// so iOS does not re-anchor the Lock Screen, Control Center or CarPlay scrubber to a stale value.
  private func projectElapsed(into info: inout [String: Any], at now: CFAbsoluteTime = CFAbsoluteTimeGetCurrent()) {
    guard let lastElapsed = lastClockElapsed, let lastRate = lastClockRate else { return }
    var projected = max(0, lastElapsed + lastRate * max(0, now - lastClockAt))
    if let duration = info[MPMediaItemPropertyPlaybackDuration] as? Double, duration.isFinite, duration > 0 {
      projected = min(duration, projected)
    }
    info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = projected
    info[MPNowPlayingInfoPropertyPlaybackRate] = lastRate
    lastClockElapsed = projected
    lastClockAt = now
  }

  private static let maxArtworkBytes = 10 * 1024 * 1024
  private static let maxArtworkPixels = 600

  private static func decodeArtwork(_ source: CGImageSource?) -> UIImage? {
    guard let source else { return nil }
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxArtworkPixels,
      kCGImageSourceShouldCacheImmediately: true,
    ] as CFDictionary) else {
      return nil
    }
    return UIImage(cgImage: cgImage)
  }

  private func loadArtwork(_ url: URL) {
    artworkTask?.cancel()
    artworkTask = nil
    artworkRequestId += 1
    let requestId = artworkRequestId
    artworkUrl = url
    artworkLoadingUrl = url
    artwork = nil
    let apply: @MainActor (UIImage?) -> Void = { [weak self] image in
      guard let self, self.artworkRequestId == requestId, self.artworkUrl == url else {
        return
      }
      self.artworkTask = nil
      self.artworkLoadingUrl = nil
      guard let image else {
        self.artworkUrl = nil
        return
      }
      let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
      self.artwork = artwork
      guard var info = MPNowPlayingInfoCenter.default().nowPlayingInfo else {
        return
      }
      self.projectElapsed(into: &info)
      info[MPMediaItemPropertyArtwork] = artwork
      MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
    if url.isFileURL {
      DispatchQueue.global(qos: .utility).async {
        let image = Self.decodeArtwork(CGImageSourceCreateWithURL(url as CFURL, nil))
        DispatchQueue.main.async { apply(image) }
      }
      return
    }
    let task = artworkSession.dataTask(with: url) { data, response, _ in
      guard let status = (response as? HTTPURLResponse)?.statusCode,
            (200..<300).contains(status),
            let data, data.count <= Self.maxArtworkBytes else {
        DispatchQueue.main.async { apply(nil) }
        return
      }
      let image = Self.decodeArtwork(CGImageSourceCreateWithData(data as CFData, nil))
      DispatchQueue.main.async { apply(image) }
    }
    artworkTask = task
    task.resume()
  }
}
