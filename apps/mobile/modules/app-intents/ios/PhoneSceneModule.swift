import ExpoModulesCore
import UIKit

/// AppState follows the most active scene, which may be the car while the phone is locked.
public final class PhoneSceneModule: Module {
  private var observers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("SquirmyPhoneScene")
    Events("onActivityChange")

    OnCreate { [weak self] in
      for name in [UIScene.didActivateNotification, UIScene.willDeactivateNotification,
                   UIScene.didEnterBackgroundNotification, UIScene.didDisconnectNotification] {
        let token = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
          MainActor.assumeIsolated {
            guard let scene = note.object as? UIWindowScene, scene.session.role == .windowApplication else { return }
            // During willDeactivate the outgoing scene can still report foregroundActive.
            self?.sendEvent("onActivityChange", [
              "active": name == UIScene.didActivateNotification || Self.active(excluding: scene)
            ])
          }
        }
        self?.observers.append(token)
      }
    }
    AsyncFunction("isActive") { () -> Bool in
      MainActor.assumeIsolated { Self.active() }
    }.runOnQueue(.main)
    OnDestroy { [weak self] in
      self?.observers.forEach(NotificationCenter.default.removeObserver)
      self?.observers.removeAll()
    }
  }

  @MainActor private static func active(excluding outgoing: UIScene? = nil) -> Bool {
    UIApplication.shared.connectedScenes.contains {
      $0 !== outgoing && $0.session.role == .windowApplication && $0.activationState == .foregroundActive
    }
  }
}
