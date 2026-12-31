import AVFoundation
import Observation
import SwiftUI
import WatchKit

/**
 * Where this watch's sound goes and how loud: the route's name and glyph ("AirPods Pro",
 * `airpodspro`), and the system output volume, for Now Playing's output button and its
 * volume indicator. Read only; the crown sets the volume through `SystemVolumeControl`.
 */
@MainActor
@Observable
final class AudioOutput {
  static let shared = AudioOutput()

  private(set) var name = DeviceIdentity.localName
  private(set) var symbol = "applewatch"
  /// Headphones or a speaker are connected (not the watch alone).
  private(set) var hasHeadphones = false
  /// The system volume, 0–1.
  private(set) var volume: Double

  @ObservationIgnored private var observation: NSKeyValueObservation?
  @ObservationIgnored private var routeObserver: NSObjectProtocol?
  @ObservationIgnored private var resetObserver: NSObjectProtocol?

  private init() {
    let session = AVAudioSession.sharedInstance()
    volume = Double(session.outputVolume)
    observeVolume(session)
    routeObserver = NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.refresh() }
    }
    resetObserver = NotificationCenter.default.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        let session = AVAudioSession.sharedInstance()
        self.volume = Double(session.outputVolume)
        self.observeVolume(session)
        self.refresh()
      }
    }
    refresh()
  }

  private func observeVolume(_ session: AVAudioSession) {
    observation?.invalidate()
    observation = session.observe(\.outputVolume, options: [.new]) { [weak self] _, change in
      guard let value = change.newValue else { return }
      DispatchQueue.main.async { [weak self] in
        MainActor.assumeIsolated { self?.volume = Double(value) }
      }
    }
  }

  func refresh() {
    guard let output = AVAudioSession.sharedInstance().currentRoute.outputs.first else {
      (name, symbol, hasHeadphones) = (DeviceIdentity.localName, "applewatch", false)
      return
    }
    switch output.portType {
    case .bluetoothA2DP, .bluetoothLE, .bluetoothHFP, .headphones:
      let lower = output.portName.lowercased()
      symbol = lower.contains("airpods pro") ? "airpodspro" : lower.contains("airpods max") ? "airpodsmax" : lower.contains("airpods") ? "airpods" : lower.contains("beats") ? "beats.headphones" : "headphones"
      name = output.portName
      hasHeadphones = true
    case .builtInSpeaker, .builtInReceiver:
      (name, symbol, hasHeadphones) = (DeviceIdentity.localName, "applewatch", false)
    default:
      (name, symbol, hasHeadphones) = (output.portName.isEmpty ? DeviceIdentity.localName : output.portName, "hifispeaker", true)
    }
  }
}

/**
 * WatchKit's volume control, which takes the Digital Crown for the system volume while the
 * watch itself plays. It is drawn nearly invisible: Now Playing draws its own indicator.
 */
struct SystemVolumeControl: WKInterfaceObjectRepresentable {
  var focused: Bool

  func makeWKInterfaceObject(context: Context) -> WKInterfaceVolumeControl {
    let control = WKInterfaceVolumeControl(origin: .local)
    control.setTintColor(UIColor(Theme.accent))
    return control
  }

  func updateWKInterfaceObject(_ control: WKInterfaceVolumeControl, context: Context) {
    if focused { control.focus() } else { control.resignFocus() }
  }

  static func dismantleWKInterfaceObject(_ control: WKInterfaceVolumeControl, coordinator: ()) {
    control.resignFocus()
  }
}
