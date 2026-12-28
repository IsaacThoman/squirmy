import CarPlay
internal import Expo
import Intents
internal import SquirmyCarPlay
import UIKit

// CarPlay enables multiple scenes. Keep the single phone window if iPadOS asks for another.
@objc(SquirmyCarPlayPhoneSceneDelegate)
final class SquirmyCarPlayPhoneSceneDelegate: SquirmySceneDelegate {
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    if let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
       let current = provider.window?.windowScene, current !== scene {
      self.scene(current, openURLContexts: connectionOptions.urlContexts)
      connectionOptions.userActivities.forEach { self.scene(current, continue: $0) }
      if let shortcut = connectionOptions.shortcutItem {
        windowScene(current, performActionFor: shortcut) { _ in }
      }
      UIApplication.shared.requestSceneSessionDestruction(session, options: nil)
      UIApplication.shared.requestSceneSessionActivation(current.session, userActivity: nil, options: nil)
      return
    }
    super.scene(scene, willConnectTo: session, options: connectionOptions)
  }
}

@objc(SquirmyCarPlaySceneDelegate)
final class SquirmyCarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  func templateApplicationScene(
    _ scene: CPTemplateApplicationScene,
    didConnect interfaceController: CPInterfaceController
  ) {
    CarPlayRuntime.shared.connect(interfaceController, scene: scene)
    SquirmyReactHost.startIfNeeded()
  }

  func templateApplicationScene(
    _ scene: CPTemplateApplicationScene,
    didDisconnectInterfaceController interfaceController: CPInterfaceController
  ) {
    CarPlayRuntime.shared.disconnect(interfaceController)
  }

  func sceneDidBecomeActive(_ scene: UIScene) { updateActivation(scene) }
  func sceneWillResignActive(_ scene: UIScene) { updateActivation(scene) }
  func sceneWillEnterForeground(_ scene: UIScene) { updateActivation(scene) }
  func sceneDidEnterBackground(_ scene: UIScene) { updateActivation(scene) }

  private func updateActivation(_ scene: UIScene) {
    guard let scene = scene as? CPTemplateApplicationScene else { return }
    CarPlayRuntime.shared.updateActivation(scene)
  }
}

@objc(SquirmyCarPlayMediaIntentHandler)
final class SquirmyPlayMediaIntentHandler: NSObject, INPlayMediaIntentHandling {
  private static let mediaTypes: [String: INMediaItemType] = [
    "track": .song, "album": .album, "artist": .artist, "playlist": .playlist,
  ]
  private static let identifierPrefix = "squirmy:"

  func resolveMediaItems(
    for intent: INPlayMediaIntent,
    with completion: @escaping @Sendable ([INPlayMediaMediaItemResolutionResult]) -> Void
  ) {
    if let item = intent.mediaItems?.first, item.identifier?.hasPrefix(Self.identifierPrefix) == true {
      completion(INPlayMediaMediaItemResolutionResult.successes(with: [item]))
      return
    }
    guard Self.query(for: intent) != nil else {
      completion([.notRequired()])
      return
    }
    request(intent, resolve: true) { _, match in
      guard let id = match?["id"] as? String,
            let title = match?["title"] as? String,
            let kind = match?["type"] as? String,
            let type = Self.mediaTypes[kind] else {
        completion([.unsupported()])
        return
      }
      let item = INMediaItem(identifier: Self.identifierPrefix + id, title: title, type: type, artwork: nil)
      completion(INPlayMediaMediaItemResolutionResult.successes(with: [item]))
    }
  }

  func handle(intent: INPlayMediaIntent, completion: @escaping (INPlayMediaIntentResponse) -> Void) {
    request(intent, resolve: false) { success, _ in
      completion(INPlayMediaIntentResponse(code: success ? .success : .failure, userActivity: nil))
    }
  }

  private static func query(for intent: INPlayMediaIntent) -> String? {
    let item = intent.mediaItems?.first ?? intent.mediaContainer
    let search = intent.mediaSearch
    let clean: (String?) -> String? = { value in
      guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
      return trimmed
    }
    if let title = clean(item?.title) { return title }
    let name = clean(search?.mediaName) ?? clean(search?.albumName)
    let artist = clean(search?.artistName)
    if let name, let artist, !name.localizedCaseInsensitiveContains(artist) {
      return "\(name) \(artist)"
    }
    return name ?? artist
  }

  private func request(_ intent: INPlayMediaIntent, resolve: Bool,
                       completion: @escaping (Bool, [String: Any]?) -> Void) {
    let item = intent.mediaItems?.first ?? intent.mediaContainer
    let mediaType = item?.type ?? intent.mediaSearch?.mediaType
    let type = Self.mediaTypes.first { $0.value == mediaType }?.key
    let identifier = item?.identifier.flatMap {
      $0.hasPrefix(Self.identifierPrefix) ? String($0.dropFirst(Self.identifierPrefix.count)) : nil
    }
    let query = Self.query(for: intent)
    let shuffle = intent.playShuffled
    let resume = intent.resumePlayback ?? (query == nil && identifier == nil)

    DispatchQueue.main.async {
      let app = UIApplication.shared
      var task = UIBackgroundTaskIdentifier.invalid
      var finished = false
      func finish(_ success: Bool, _ match: [String: Any]?) {
        guard !finished else { return }
        finished = true
        completion(success, match)
        if task != .invalid { app.endBackgroundTask(task) }
      }
      task = app.beginBackgroundTask(withName: "Play Siri request") { finish(false, nil) }
      SquirmyReactHost.startIfNeeded()
      CarPlayRuntime.shared.publishMediaIntent(
        query: query,
        mediaType: type,
        mediaId: identifier,
        shuffle: shuffle,
        resume: resume,
        resolve: resolve,
        completion: finish
      )
    }
  }
}
