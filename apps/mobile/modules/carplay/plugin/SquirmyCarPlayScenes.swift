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
    if let current = Self.existingPhoneScene(excluding: scene) {
      Self.forward(connectionOptions, to: current)
      UIApplication.shared.requestSceneSessionDestruction(session, options: nil)
      UIApplication.shared.requestSceneSessionActivation(current.session, userActivity: nil, options: nil)
      return
    }
    super.scene(scene, willConnectTo: session, options: connectionOptions)
  }
}

@objc(SquirmyCarPlaySceneDelegate)
final class SquirmyCarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  private weak var carScene: CPTemplateApplicationScene?

  func templateApplicationScene(
    _ scene: CPTemplateApplicationScene,
    didConnect interfaceController: CPInterfaceController
  ) {
    carScene = scene
    CarPlayRuntime.shared.connect(interfaceController, scene: scene)
    SquirmyReactHost.startIfNeeded()
  }

  func templateApplicationScene(
    _ scene: CPTemplateApplicationScene,
    didDisconnectInterfaceController interfaceController: CPInterfaceController
  ) {
    if carScene === scene { carScene = nil }
    CarPlayRuntime.shared.disconnect(interfaceController)
  }

  func sceneDidBecomeActive(_ scene: UIScene) { updateActivation(scene, active: true) }
  func sceneWillResignActive(_ scene: UIScene) { updateActivation(scene, active: false) }
  func sceneDidEnterBackground(_ scene: UIScene) { updateActivation(scene, active: false) }

  private func updateActivation(_ scene: UIScene, active: Bool) {
    guard let scene = scene as? CPTemplateApplicationScene else { return }
    CarPlayRuntime.shared.updateActivation(scene, active: active)
  }

  func contentStyleDidChange(_ contentStyle: UIUserInterfaceStyle) {
    guard let carScene else { return }
    CarPlayRuntime.shared.updateContentStyle(carScene, style: contentStyle)
  }
}

@objc(SquirmyCarPlayMediaIntentHandler)
final class SquirmyPlayMediaIntentHandler: NSObject, INPlayMediaIntentHandling {
  private static let mediaTypes: [String: INMediaItemType] = [
    "track": .song, "album": .album, "artist": .artist, "playlist": .playlist,
  ]
  private static let identifierPrefix = "squirmy:"
  // SiriKit has no mix type. Keep it in the identifier across resolve -> handle.
  private static let mixPrefix = "mix:"

  private static func item(for intent: INPlayMediaIntent) -> INMediaItem? {
    if let first = intent.mediaItems?.first,
       first.identifier?.hasPrefix(identifierPrefix) == true || clean(first.title) != nil {
      return first
    }
    return intent.mediaContainer ?? intent.mediaItems?.first
  }

  private static func clean(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
    return trimmed
  }

  func resolveMediaItems(
    for intent: INPlayMediaIntent,
    with completion: @escaping @Sendable ([INPlayMediaMediaItemResolutionResult]) -> Void
  ) {
    if let item = Self.item(for: intent), item.identifier?.hasPrefix(Self.identifierPrefix) == true {
      completion(INPlayMediaMediaItemResolutionResult.successes(with: [item]))
      return
    }
    guard Self.query(for: intent) != nil else {
      completion([.notRequired()])
      return
    }
    request(intent, resolve: true) { success, match in
      guard success, let id = match?["id"] as? String,
            let title = match?["title"] as? String,
            let kind = match?["type"] as? String,
            let type = kind == "mix" ? INMediaItemType.playlist : Self.mediaTypes[kind] else {
        completion([.unsupported()])
        return
      }
      let identifier = Self.identifierPrefix + (kind == "mix" ? Self.mixPrefix : "") + id
      let item = INMediaItem(identifier: identifier, title: title, type: type, artwork: nil)
      completion(INPlayMediaMediaItemResolutionResult.successes(with: [item]))
    }
  }

  func handle(intent: INPlayMediaIntent, completion: @escaping (INPlayMediaIntentResponse) -> Void) {
    request(intent, resolve: false) { success, _ in
      completion(INPlayMediaIntentResponse(code: success ? .success : .failure, userActivity: nil))
    }
  }

  private static func query(for intent: INPlayMediaIntent) -> String? {
    let item = Self.item(for: intent)
    let search = intent.mediaSearch
    let name = clean(item?.title) ?? clean(search?.mediaName) ?? clean(search?.albumName)
    let artist = clean(search?.artistName)
    if let name, let artist, !name.localizedCaseInsensitiveContains(artist) {
      return "\(name) \(artist)"
    }
    if let named = name ?? artist { return named }
    let tags = (search?.genreNames ?? []) + (search?.moodNames ?? [])
    return clean(tags.compactMap(clean).joined(separator: " "))
  }

  private func request(_ intent: INPlayMediaIntent, resolve: Bool,
                       completion: @escaping (Bool, [String: Any]?) -> Void) {
    let item = Self.item(for: intent)
    let search = intent.mediaSearch
    let mediaType = (item?.type ?? .unknown) == .unknown ? search?.mediaType : item?.type
    let rawId = (item?.identifier ?? search?.mediaIdentifier).flatMap {
      $0.hasPrefix(Self.identifierPrefix) ? String($0.dropFirst(Self.identifierPrefix.count)) : nil
    }
    let mix = rawId?.hasPrefix(Self.mixPrefix) == true
    let identifier = mix ? rawId.map { String($0.dropFirst(Self.mixPrefix.count)) } : rawId
    let byTag = mediaType == .genre || (Self.clean(item?.title) == nil && Self.clean(search?.mediaName) == nil
      && Self.clean(search?.albumName) == nil && Self.clean(search?.artistName) == nil
      && (search?.genreNames?.isEmpty == false || search?.moodNames?.isEmpty == false))
    let type = mix || byTag ? "mix" : Self.mediaTypes.first { $0.value == mediaType }?.key
    let query = Self.query(for: intent)
    let shuffle = intent.playShuffled
    let resume = search?.reference == .currentlyPlaying || (intent.resumePlayback ?? (query == nil && identifier == nil))
    let libraryOnly = search?.reference == .my
    let placement: String? = switch intent.playbackQueueLocation {
    case .next: "next"
    case .later: "last"
    default: nil
    }
    let repeatMode: String? = switch intent.playbackRepeatMode {
    case .none: "off"
    case .one: "one"
    case .all: "all"
    default: nil
    }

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
        placement: placement,
        repeatMode: repeatMode,
        libraryOnly: libraryOnly,
        completion: finish
      )
    }
  }
}
