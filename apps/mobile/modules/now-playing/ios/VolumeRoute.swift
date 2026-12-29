#if os(iOS)
import AVFoundation
import UIKit

enum VolumeRoute {
  /// Car audio has its own level. A headless phone has no view that can move the system slider.
  static func canControl(hasPhoneWindow: Bool, outputs: [AVAudioSession.Port]) -> Bool {
    hasPhoneWindow && !outputs.contains(.carAudio)
  }

  @MainActor static func window() -> UIWindow? {
    let phone = UIApplication.shared.connectedScenes
      .filter { $0.session.role == .windowApplication }
      .compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType)
    return canControl(hasPhoneWindow: phone != nil, outputs: outputs) ? phone : nil
  }
}
#endif
