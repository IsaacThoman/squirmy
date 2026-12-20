import ExpoModulesCore
import Foundation

public final class CarPlayModule: Module {
  private static var carPlayConfigured: Bool {
    guard let manifest = Bundle.main.object(forInfoDictionaryKey: "UIApplicationSceneManifest") as? [String: Any],
          let configs = manifest["UISceneConfigurations"] as? [String: Any],
          let carPlay = configs["CPTemplateApplicationSceneSessionRoleApplication"] as? [Any] else {
      return false
    }
    return !carPlay.isEmpty
  }

  public func definition() -> ModuleDefinition {
    Name("SquirmyCarPlay")
    Events("onStateChange", "onSelect", "onTemplateAppear", "onMediaIntent")

    OnCreate { [weak self] in
      // Skip initializing CarPlayRuntime (and loading CarPlay.framework) when CarPlay is not enabled in this build.
      guard Self.carPlayConfigured else { return }
      DispatchQueue.main.async {
        guard let self else { return }
        CarPlayRuntime.shared.listen(self) { [weak self] name, payload in self?.sendEvent(name, payload) }
      }
    }

    OnDestroy { [weak self] in
      guard Self.carPlayConfigured, let self else { return }
      DispatchQueue.main.async { CarPlayRuntime.shared.stopListening(self) }
    }

    AsyncFunction("getState") {
      MainActor.assumeIsolated { CarPlayRuntime.shared.state() }
    }.runOnQueue(.main)

    AsyncFunction("setRoot") { (tabs: [[String: Any]], reset: Bool?, promise: Promise) in
      let models = try Self.decode([CarPlayList].self, from: tabs)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          CarPlayRuntime.shared.setRoot(models, reset: reset == true, completion: Self.resolve(promise))
        }
      }
    }

    AsyncFunction("push") { (list: [String: Any], promise: Promise) in
      let model = try Self.decode(CarPlayList.self, from: list)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          CarPlayRuntime.shared.push(model, completion: Self.resolve(promise))
        }
      }
    }

    AsyncFunction("update") { (list: [String: Any]) in
      let model = try Self.decode(CarPlayList.self, from: list)
      DispatchQueue.main.async {
        MainActor.assumeIsolated { CarPlayRuntime.shared.update(model) }
      }
    }

    AsyncFunction("pop") { (promise: Promise) in
      DispatchQueue.main.async {
        MainActor.assumeIsolated { CarPlayRuntime.shared.pop(completion: Self.resolve(promise)) }
      }
    }

    AsyncFunction("popToRoot") { (promise: Promise) in
      DispatchQueue.main.async {
        MainActor.assumeIsolated { CarPlayRuntime.shared.popToRoot(completion: Self.resolve(promise)) }
      }
    }

    AsyncFunction("showNowPlaying") { (promise: Promise) in
      DispatchQueue.main.async {
        MainActor.assumeIsolated { CarPlayRuntime.shared.showNowPlaying(completion: Self.resolve(promise)) }
      }
    }

    AsyncFunction("setNowPlaying") { (state: [String: Any]) in
      let model = try Self.decode(CarPlayNowPlaying.self, from: state)
      DispatchQueue.main.async {
        MainActor.assumeIsolated { CarPlayRuntime.shared.setNowPlaying(model) }
      }
    }

    AsyncFunction("showAlert") { (title: String, detail: String?, promise: Promise) in
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          CarPlayRuntime.shared.showAlert(title: title, detail: detail, completion: Self.resolve(promise))
        }
      }
    }

    AsyncFunction("finishSelection") { (requestId: String) in
      DispatchQueue.main.async {
        MainActor.assumeIsolated { CarPlayRuntime.shared.finishSelection(requestId) }
      }
    }

    AsyncFunction("takeMediaIntents") {
      MainActor.assumeIsolated { CarPlayRuntime.shared.takeMediaIntents() }
    }.runOnQueue(.main)

    AsyncFunction("completeMediaIntent") { (id: String, success: Bool, match: [String: Any]?) in
      MainActor.assumeIsolated { CarPlayRuntime.shared.completeMediaIntent(id, success: success, match: match) }
    }.runOnQueue(.main)
  }

  private static func decode<T: Decodable>(_ type: T.Type, from value: Any) throws -> T {
    try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: value))
  }

  private static func resolve(_ promise: Promise) -> (Bool, Error?) -> Void {
    { success, error in
      if let error {
        promise.reject(error)
      } else {
        promise.resolve(success)
      }
    }
  }
}
