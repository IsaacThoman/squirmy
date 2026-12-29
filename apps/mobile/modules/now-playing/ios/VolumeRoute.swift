#if os(iOS)
import AVFoundation
import UIKit

struct VolumeRoute: Equatable {
  let windowID: ObjectIdentifier
  let outputIDs: [String]

  /// Car audio has its own level. A headless phone has no view that can move the system slider.
  static func canControl(hasPhoneWindow: Bool, outputs: [AVAudioSession.Port]) -> Bool {
    hasPhoneWindow && !outputs.contains(.carAudio)
  }

  @MainActor static func current() -> (window: UIWindow, route: VolumeRoute)? {
    let phone = UIApplication.shared.connectedScenes
      .filter { $0.session.role == .windowApplication }
      .compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    guard canControl(hasPhoneWindow: phone != nil, outputs: outputs.map(\.portType)), let phone else { return nil }
    return (phone, VolumeRoute(windowID: ObjectIdentifier(phone), outputIDs: outputs.map(\.uid)))
  }

  /// The off-screen slider can take another turn to register. Its readiness doesn't change
  /// which device applies gain, and a queued adjustment belongs only to its original output.
  @MainActor func moveWhenReady(
    to volume: Float, read: @escaping () -> (VolumeRoute, UISlider?)?, reportLevel: @escaping () -> Void
  ) {
    func attempt(retry: Bool) {
      guard let (route, slider) = read() else { return }
      guard route == self else { return reportLevel() }
      if let slider, slider.isEnabled {
        slider.value = volume
      } else if retry {
        DispatchQueue.main.async { attempt(retry: false) }
      } else {
        reportLevel()
      }
    }
    DispatchQueue.main.async { attempt(retry: true) }
  }
}
#endif
