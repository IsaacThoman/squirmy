import AVFoundation
import AVKit
import ExpoModulesCore
import UIKit

struct NowPlayingItem: Record {
  @Field var entryId: String = ""
  @Field var title: String = ""
  @Field var artist: String?
  @Field var album: String?
  @Field var artworkUrl: String?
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
    didPresent(routePickerView, finished: false)
  }

  func routePickerViewDidEndPresentingRoutes(_ routePickerView: AVRoutePickerView) {
    didPresent(routePickerView, finished: true)
  }

  private func didPresent(_ picker: AVRoutePickerView, finished: Bool) {
    // tvOS can deliver dismissal on PineBoard's XPC queue. Serialize both callbacks
    // with the presentation timeout and ignore a late reply from a retired picker.
    DispatchQueue.main.async { [weak self] in
      guard let self, picker.delegate === self else { return }
      let pending = self.pending
      self.pending = nil
      if finished {
        picker.delegate = nil
        picker.removeFromSuperview()
      }
      pending?.resolve()
    }
  }
}
#endif

/**
 * Shows what is playing on the lock screen and in Control Center, and forwards their
 * buttons to JavaScript as `onRemoteCommand` events instead of acting on a player, so the
 * app can turn them into session commands (and the star into the heart). Also forwards what the audio session reports:
 * `onInterruption` (a call or Siri began, or ended and may resume) and `onRouteChange`
 * (headphones unplugged), which the player could only guess at from its own state.
 */
public class NowPlayingModule: Module {
  private let info = NowPlayingInfo()
  private lazy var commands = RemoteCommands { [weak self] event, payload in
    self?.sendEvent(event, payload)
  }
  private var observers: [NSObjectProtocol] = []
  /** The system output picker, kept invisible in the view on top, whose button `showRoutePicker` presses. */
  private weak var routePicker: AVRoutePickerView?
  #if os(tvOS)
  private let routePickerDelegate = RoutePickerDelegate()
  #endif
  private let background = LoadingBackgroundTask()

  public override func didStartListening(event: String) {
    commands.listening(event, true)
  }

  public override func didStopListening(event: String) {
    commands.listening(event, false)
  }

  public func definition() -> ModuleDefinition {
    Name("SquirmyNowPlaying")

    Events("onRemoteCommand", "onIdlePlay", "onBackgroundTimeExpired", "onInterruption", "onRouteChange")

    OnCreate { [weak self] in
      guard let self else { return }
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
          guard let elapsed = note.userInfo?["elapsed"] as? Double, let rate = note.userInfo?["rate"] as? Double else { return }
          self?.info.setPlayback(elapsed: elapsed, rate: rate)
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
      self.commands.setShowingItem(true)
      self.info.setItem(entryId: item.entryId, title: item.title, artist: item.artist, album: item.album,
                        durationMs: item.durationMs, artworkUrl: item.artworkUrl)
    }.runOnQueue(.main)

    AsyncFunction("setPlayback") { (playing: Bool, positionMs: Double, rate: Double?) in
      let speed = rate.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 1.0
      self.info.setPlayback(elapsed: positionMs / 1000, rate: playing ? speed : 0)
    }.runOnQueue(.main)

    AsyncFunction("setQueue") { (index: Int?, count: Int?, shuffle: Bool, repeatMode: String) in
      self.commands.setModes(shuffle: shuffle, repeatMode: repeatMode)
      self.info.setQueuePosition(index, count)
    }.runOnQueue(.main)

    AsyncFunction("setCarPlayConnected") { (connected: Bool) in
      self.commands.setCarPlayConnected(connected)
    }.runOnQueue(.main)

    AsyncFunction("setFavorite") { (available: Bool, active: Bool, label: String) in
      self.commands.setFavorite(Favorite(available: available, active: active, label: label))
    }.runOnQueue(.main)

    AsyncFunction("holdBackgroundTime") { [weak self] (entryId: String?) in
      self?.background.hold(entryId) { [weak self] expired in
        self?.sendEvent("onBackgroundTimeExpired", ["entryId": expired])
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
      self.observers.forEach { NotificationCenter.default.removeObserver($0) }
      self.observers.removeAll()
      DispatchQueue.main.async {
        self.commands.setCarPlayConnected(false)
        self.clear()
        self.routePicker?.removeFromSuperview()
        self.routePicker = nil
        self.background.end()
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

  private func clear() {
    commands.setShowingItem(false)
    info.clear()
  }
}
