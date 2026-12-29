import ExpoModulesCore
import Foundation

public final class CarPlayModule: Module {
  private static let disconnectedState: [String: Any] = [
    "connected": false,
    "active": false,
    "generation": 0,
    "maximumItems": 100,
    "maximumSections": 10,
    "maximumTabCount": 4,
    "maximumImageRowItems": 4,
    "maximumHeaderActions": 0,
    "listImagePixels": 120,
    "chipImagePixels": 120,
    "imageRowImagePixels": 240,
    "headerImagePixels": 360,
  ]

  /// Single serial queue for JSON decoding + dispatch to MainActor so overlapping `setRoot`,
  /// `push`, `update`, and `finishSelection` calls never execute out of order.
  private static let decodeQueue = DispatchQueue(label: "squirmy.carplay.decode", qos: .userInitiated)
  private let decoder = JSONDecoder()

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
      guard Self.carPlayConfigured, let self else { return }
      self.enqueueMain { [self] in
        CarPlayRuntime.shared.listen(self) { [weak self] name, payload in self?.sendEvent(name, payload) }
      }
    }

    OnStartObserving("onSelect") { [weak self] in
      guard Self.carPlayConfigured, let self else { return }
      self.enqueueMain { CarPlayRuntime.shared.setObservingSelections(true, for: self) }
    }

    OnStopObserving("onSelect") { [weak self] in
      guard Self.carPlayConfigured, let self else { return }
      self.enqueueMain { CarPlayRuntime.shared.setObservingSelections(false, for: self) }
    }

    OnDestroy { [weak self] in
      guard Self.carPlayConfigured, let self else { return }
      self.enqueueMain { CarPlayRuntime.shared.stopListening(self) }
    }

    Function("getInitialState") { () -> [String: Any] in
      guard Self.carPlayConfigured else { return Self.disconnectedState }
      return CarPlayRuntime.currentStateSnapshot()
    }

    AsyncFunction("getState") { () -> [String: Any] in
      guard Self.carPlayConfigured else { return Self.disconnectedState }
      return MainActor.assumeIsolated { CarPlayRuntime.shared.state() }
    }.runOnQueue(.main)

    AsyncFunction("setRoot") { (tabs: [[String: Any]], reset: Bool?, promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueDecode(promise: promise) {
        let models = try self.decode([CarPlayList].self, from: tabs)
        return { CarPlayRuntime.shared.setRoot(models, reset: reset == true, completion: Self.resolve(promise)) }
      }
    }

    AsyncFunction("setRootJson") { (json: String, reset: Bool?, promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueDecode(promise: promise) {
        let models = try self.decodeJson([CarPlayList].self, from: json)
        return { CarPlayRuntime.shared.setRoot(models, reset: reset == true, completion: Self.resolve(promise)) }
      }
    }

    AsyncFunction("push") { (list: [String: Any], finishRequestId: String?, promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueDecode(promise: promise, finishRequestId: finishRequestId) {
        let model = try self.decode(CarPlayList.self, from: list)
        return { CarPlayRuntime.shared.push(model, finishRequestId: finishRequestId, completion: Self.resolve(promise)) }
      }
    }

    AsyncFunction("pushJson") { (json: String, finishRequestId: String?, promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueDecode(promise: promise, finishRequestId: finishRequestId) {
        let model = try self.decodeJson(CarPlayList.self, from: json)
        return { CarPlayRuntime.shared.push(model, finishRequestId: finishRequestId, completion: Self.resolve(promise)) }
      }
    }

    AsyncFunction("update") { (list: [String: Any], promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(nil); return }
      self.enqueueDecode(promise: promise) {
        let model = try self.decode(CarPlayList.self, from: list)
        return {
          CarPlayRuntime.shared.update(model)
          promise.resolve(nil)
        }
      }
    }

    AsyncFunction("updateJson") { (json: String, promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(nil); return }
      self.enqueueDecode(promise: promise) {
        let model = try self.decodeJson(CarPlayList.self, from: json)
        return {
          CarPlayRuntime.shared.update(model)
          promise.resolve(nil)
        }
      }
    }

    AsyncFunction("pop") { (promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueMain(promise: promise) { CarPlayRuntime.shared.pop(completion: Self.resolve(promise)) }
    }

    AsyncFunction("popToRoot") { (promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueMain(promise: promise) { CarPlayRuntime.shared.popToRoot(completion: Self.resolve(promise)) }
    }

    AsyncFunction("showNowPlaying") { (promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueMain(promise: promise) { CarPlayRuntime.shared.showNowPlaying(completion: Self.resolve(promise)) }
    }

    AsyncFunction("setNowPlaying") { (state: [String: Any], promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(nil); return }
      self.enqueueDecode(promise: promise) {
        let model = try self.decode(CarPlayNowPlaying.self, from: state)
        return {
          CarPlayRuntime.shared.setNowPlaying(model)
          promise.resolve(nil)
        }
      }
    }

    AsyncFunction("showAlert") { (title: String, detail: String?, promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueMain(promise: promise) { CarPlayRuntime.shared.showAlert(title: title, detail: detail, completion: Self.resolve(promise)) }
    }

    AsyncFunction("dismissAlert") { (promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(false); return }
      self.enqueueMain(promise: promise) { CarPlayRuntime.shared.dismissAlert(completion: Self.resolve(promise)) }
    }

    AsyncFunction("finishSelection") { (requestId: String, promise: Promise) in
      guard Self.carPlayConfigured else { promise.resolve(nil); return }
      self.enqueueMain(promise: promise) {
        CarPlayRuntime.shared.finishSelection(requestId)
        promise.resolve(nil)
      }
    }

    AsyncFunction("takeMediaIntents") { () -> [[String: Any]] in
      guard Self.carPlayConfigured else { return [] }
      return MainActor.assumeIsolated { CarPlayRuntime.shared.takeMediaIntents() }
    }.runOnQueue(.main)

    AsyncFunction("completeMediaIntent") { (id: String, success: Bool, match: [String: Any]?) in
      guard Self.carPlayConfigured else { return }
      MainActor.assumeIsolated { CarPlayRuntime.shared.completeMediaIntent(id, success: success, match: match) }
    }.runOnQueue(.main)
  }

  private func enqueueMain(promise: Promise? = nil, _ work: @escaping @MainActor () -> Void) {
    Self.decodeQueue.async {
      DispatchQueue.main.async {
        if let promise, !CarPlayRuntime.shared.isListening(self) { promise.resolve(false); return }
        work()
      }
    }
  }

  private func enqueueDecode(promise: Promise, finishRequestId: String? = nil,
                             _ work: @escaping () throws -> (@MainActor () -> Void)) {
    Self.decodeQueue.async {
      do {
        let apply = try work()
        DispatchQueue.main.async {
          guard CarPlayRuntime.shared.isListening(self) else { promise.resolve(false); return }
          apply()
        }
      } catch {
        DispatchQueue.main.async {
          if let finishRequestId { CarPlayRuntime.shared.finishSelection(finishRequestId) }
          promise.reject(error)
        }
      }
    }
  }

  private func decode<T: Decodable>(_ type: T.Type, from value: Any) throws -> T {
    try decoder.decode(type, from: JSONSerialization.data(withJSONObject: value))
  }

  private func decodeJson<T: Decodable>(_ type: T.Type, from json: String) throws -> T {
    try decoder.decode(type, from: Data(json.utf8))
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
