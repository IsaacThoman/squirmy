import ExpoModulesCore
import UIKit

/// Installs `PhoneScreenTimers` at launch, before either scene starts React Native.
public class CarPlayAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    MainActor.assumeIsolated { PhoneScreenTimers.installIfCarPlay() }
    return true
  }
}
