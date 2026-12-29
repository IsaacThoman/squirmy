import Foundation
import Intents

/**
 * Feeds SiriKit's media suggestion engine (`INUpcomingMediaManager`, `INMediaUserContext`, and
 * `INPlayMediaIntent` donations) so iOS can surface Squirmy albums, playlists and mixes in Lock
 * Screen and Control Center "Not Playing" suggestions. Opt-in from Settings; turning it off or
 * signing out clears both upcoming suggestions and donated interactions.
 */
final class MediaSuggestionsController {
  static let shared = MediaSuggestionsController()

  private static let donationGroupIdentifier = "com.squirmy.mediaSuggestions"
  private static let maxSuggestions = 8

  private struct SuggestionItem {
    let id: String
    let kind: String
    let title: String
    let subtitle: String?
    let artworkName: String?
    let artworkURL: URL?

    init?(_ raw: [String: Any]) {
      guard let id = raw["id"] as? String, !id.isEmpty,
            let kind = raw["kind"] as? String, !kind.isEmpty,
            let title = raw["title"] as? String, !title.isEmpty else { return nil }
      self.id = id
      self.kind = kind
      self.title = title
      self.subtitle = (raw["subtitle"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      self.artworkName = (raw["artwork"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      self.artworkURL = (raw["artworkUrl"] as? String).flatMap(URL.init(string:))
    }
  }

  private let queue = DispatchQueue(label: "com.squirmy.mediaSuggestions")
  private var generation: UInt64 = 0

  /// Whether this build includes SiriKit's `INPlayMediaIntent` capability and Info.plist declaration.
  static var isAvailable: Bool {
    let supported = Bundle.main.object(forInfoDictionaryKey: "INIntentsSupported") as? [String]
    return supported?.contains("INPlayMediaIntent") == true
  }

  func setSuggestions(_ rawItems: [[String: Any]], done: @escaping () -> Void = {}) {
    guard Self.isAvailable else {
      done()
      return
    }
    let items = Array(rawItems.compactMap(SuggestionItem.init).prefix(Self.maxSuggestions))
    queue.async {
      self.generation &+= 1
      let current = self.generation
      Task.detached(priority: .utility) {
        let intents = await Self.buildIntents(for: items)
        self.queue.async {
          defer { done() }
          guard self.generation == current else { return }
          Self.publishUserContext(.subscribed)
          INUpcomingMediaManager.shared.setSuggestedMediaIntents(NSOrderedSet(array: intents))
        }
      }
    }
  }

  func donate(_ rawItem: [String: Any], done: @escaping () -> Void = {}) {
    guard Self.isAvailable, let item = SuggestionItem(rawItem) else {
      done()
      return
    }
    queue.async {
      let current = self.generation
      Task.detached(priority: .utility) {
        let intent = await Self.buildIntent(for: item)
        self.queue.async {
          guard self.generation == current else {
            done()
            return
          }
          Self.publishUserContext(.subscribed)
          let response = INPlayMediaIntentResponse(code: .success, userActivity: nil)
          let interaction = INInteraction(intent: intent, response: response)
          interaction.groupIdentifier = Self.donationGroupIdentifier
          interaction.identifier = MediaSuggestionID.prefix + item.id
          interaction.direction = .outgoing
          interaction.donate { _ in done() }
        }
      }
    }
  }

  func clear(done: @escaping () -> Void = {}) {
    guard Self.isAvailable else {
      done()
      return
    }
    queue.async {
      self.generation &+= 1
      INUpcomingMediaManager.shared.setSuggestedMediaIntents(NSOrderedSet())
      // Clearing suggestions says nothing about access to music. Reset any previous
      // status, including .notSubscribed from older builds, without sharing account state.
      Self.publishUserContext(.unknown)
      INInteraction.delete(with: Self.donationGroupIdentifier) { _ in done() }
    }
  }

  private static func publishUserContext(_ status: INMediaUserContext.SubscriptionStatus) {
    let context = INMediaUserContext()
    context.subscriptionStatus = status
    context.becomeCurrent()
  }

  private static func buildIntents(for items: [SuggestionItem]) async -> [INPlayMediaIntent] {
    var intents = Array<INPlayMediaIntent?>(repeating: nil, count: items.count)
    await withTaskGroup(of: (Int, INPlayMediaIntent).self) { group in
      for (index, item) in items.enumerated() {
        group.addTask { (index, await buildIntent(for: item)) }
      }
      for await (index, intent) in group {
        intents[index] = intent
      }
    }
    return intents.compactMap { $0 }
  }

  private static func buildIntent(for item: SuggestionItem) async -> INPlayMediaIntent {
    let artwork = await loadArtwork(for: item)
    // Show the artist line under albums and songs, matching Apple Music's Lock Screen tiles;
    // playlists, mixes and artists carry their title alone.
    let artist = (item.kind == "album" || item.kind == "track") ? item.subtitle : nil
    let mediaItem = INMediaItem(
      identifier: MediaSuggestionID.prefix + item.id,
      title: item.title,
      type: mediaType(for: item.kind),
      artwork: artwork,
      artist: artist
    )
    let isContainer = item.kind != "track"
    let intent = INPlayMediaIntent(
      mediaItems: isContainer ? nil : [mediaItem],
      mediaContainer: isContainer ? mediaItem : nil,
      playShuffled: false,
      playbackRepeatMode: .unknown,
      resumePlayback: false,
      playbackQueueLocation: .now,
      playbackSpeed: nil,
      mediaSearch: nil
    )
    intent.suggestedInvocationPhrase = "Play \(item.title) in Squirmy"
    return intent
  }

  private static func loadArtwork(for item: SuggestionItem) async -> INImage? {
    if let name = item.artworkName, let file = SurfacePaths.artwork(named: name),
       let data = try? Data(contentsOf: file), !data.isEmpty {
      return INImage(imageData: data)
    }
    if let url = item.artworkURL, let data = await SurfaceStore.thumbnailData(from: url), !data.isEmpty {
      return INImage(imageData: data)
    }
    return nil
  }

  private static func mediaType(for kind: String) -> INMediaItemType {
    switch kind {
    case "album": return .album
    case "artist": return .artist
    case "playlist", "liked", "mix": return .playlist
    case "track": return .song
    default: return .music
    }
  }
}
