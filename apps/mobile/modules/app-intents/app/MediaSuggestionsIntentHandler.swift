import Foundation
import Intents
internal import SquirmyAppIntents

/**
 * Handles SiriKit `INPlayMediaIntent` requests in the app process, including taps on Lock Screen
 * and Control Center media suggestion tiles. When CarPlay is also compiled in, free-form Siri
 * voice requests without one of our suggestion identifiers forward to CarPlay's handler.
 */
@objc(SquirmyMediaIntentHandler)
final class SquirmyMediaIntentHandler: NSObject, INPlayMediaIntentHandling {
  private static let mediaTypes: [String: INMediaItemType] = [
    "track": .song,
    "album": .album,
    "artist": .artist,
    "playlist": .playlist,
    "liked": .playlist,
    "mix": .playlist,
  ]
  private static let requestTimeout: TimeInterval = 9

  private struct ParsedItem {
    let id: String
    let kind: String
    let title: String
    let mediaItem: INMediaItem
  }

  private static func carPlayHandler() -> INPlayMediaIntentHandling? {
    guard let handlerClass = NSClassFromString("SquirmyCarPlayMediaIntentHandler") as? NSObject.Type else {
      return nil
    }
    return handlerClass.init() as? INPlayMediaIntentHandling
  }

  private static func parsedItem(from intent: INPlayMediaIntent) -> ParsedItem? {
    for case let mediaItem? in [intent.mediaContainer, intent.mediaItems?.first] {
      if let item = MediaSuggestionID(mediaItem.identifier) {
        return ParsedItem(id: item.id, kind: item.kind, title: mediaItem.title ?? "", mediaItem: mediaItem)
      }
    }
    return nil
  }

  private static func query(for intent: INPlayMediaIntent) -> String? {
    let item = intent.mediaItems?.first ?? intent.mediaContainer
    let search = intent.mediaSearch
    return [item?.title, search?.mediaName, search?.artistName, search?.albumName]
      .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
      .first { !$0.isEmpty }
  }

  func resolveMediaItems(
    for intent: INPlayMediaIntent,
    with completion: @escaping @Sendable ([INPlayMediaMediaItemResolutionResult]) -> Void
  ) {
    if let parsed = Self.parsedItem(from: intent) {
      completion(INPlayMediaMediaItemResolutionResult.successes(with: [parsed.mediaItem]))
      return
    }
    if let carPlay = Self.carPlayHandler() {
      carPlay.resolveMediaItems?(for: intent, with: completion)
      return
    }
    guard let query = Self.query(for: intent) else {
      completion([.notRequired()])
      return
    }
    runBridge("search", ["query": query]) { result in
      guard let items = result?["items"] as? [[String: Any]],
            let first = items.first,
            let id = first["id"] as? String,
            let kind = first["kind"] as? String,
            let title = first["title"] as? String else {
        completion([.unsupported()])
        return
      }
      let mediaItem = INMediaItem(
        identifier: MediaSuggestionID.prefix + id,
        title: title,
        type: Self.mediaTypes[kind] ?? .music,
        artwork: nil
      )
      completion(INPlayMediaMediaItemResolutionResult.successes(with: [mediaItem]))
    }
  }

  func handle(intent: INPlayMediaIntent, completion: @escaping (INPlayMediaIntentResponse) -> Void) {
    if let parsed = Self.parsedItem(from: intent) {
      let payload: [String: Any] = [
        "item": ["id": parsed.id, "kind": parsed.kind, "title": parsed.title],
        "shuffle": intent.playShuffled ?? false,
      ]
      runBridge("playSuggestion", payload) { result in
        completion(INPlayMediaIntentResponse(code: result != nil ? .success : .failure, userActivity: nil))
      }
      return
    }
    if let carPlay = Self.carPlayHandler() {
      carPlay.handle(intent: intent, completion: completion)
      return
    }
    if let query = Self.query(for: intent) {
      // Search and play share one background lease and one SiriKit deadline.
      runBridge("playSearch", ["query": query, "shuffle": intent.playShuffled ?? false]) { result in
        completion(INPlayMediaIntentResponse(code: result != nil ? .success : .failure, userActivity: nil))
      }
      return
    }
    if intent.resumePlayback != false {
      runBridge("resumeHere", [:]) { result in
        completion(INPlayMediaIntentResponse(code: result != nil ? .success : .failure, userActivity: nil))
      }
      return
    }
    completion(INPlayMediaIntentResponse(code: .failure, userActivity: nil))
  }

  private func runBridge(
    _ action: String,
    _ payload: [String: Any],
    completion: @escaping ([String: Any]?) -> Void
  ) {
    Task { @MainActor in
      let result = try? await IntentRunner.run(action, payload, timeout: Self.requestTimeout)
      completion(result)
    }
  }
}
