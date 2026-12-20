import ExpoModulesCore
import Foundation

/**
 * JavaScript's side of Squirmy outside the app: it answers the App Intents' requests
 * (`onRequest`, `respond`), writes what the widgets show (`setSnapshot`), tells Siri what was
 * played (`donate`) and keeps the downloads Live Activity (`setDownloadActivity`).
 */
public class AppIntentsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyAppIntents")

    Events("onRequest")

    /// The build has the widget extension and its App Group.
    Constant("hasWidgets") {
      SurfacePaths.appGroup != nil
    }

    /// The build includes SiriKit's `INPlayMediaIntent` capability for Lock Screen media suggestions.
    Constant("hasMediaSuggestions") {
      MediaSuggestionsController.isAvailable
    }

    /// JavaScript is ready for requests (`true`) or no longer is.
    Function("setListening") { (listening: Bool) in
      Task { @MainActor in
        if listening {
          SquirmyIntentBridge.shared.listen { [weak self] id, action, payload in
            guard let self else {
              SquirmyIntentBridge.shared.stopListening()
              SquirmyIntentBridge.shared.respond(id, result: nil, error: "Squirmy is restarting. Please try again.")
              return
            }
            self.sendEvent("onRequest", ["id": id, "action": action, "payload": payload])
          }
        } else {
          SquirmyIntentBridge.shared.stopListening()
        }
      }
    }

    /// Deep-link URLs captured when a scene connected to a headless React Native root before JS mounted.
    AsyncFunction("takePendingURLs") { () async -> [String] in
      await MainActor.run { SquirmyIntentBridge.shared.takePendingURLs() }
    }

    Function("respond") { (id: String, result: [String: Any]?, error: String?) in
      Task { @MainActor in
        SquirmyIntentBridge.shared.respond(id, result: result, error: error)
      }
    }

    /// `snapshot` is a `SurfaceSnapshot`; `artwork` maps each cover's file name to where to get it.
    /// Resolves once it is written, so an intent's answer (after which iOS reloads the widget) comes after it.
    AsyncFunction("setSnapshot") { (snapshot: [String: Any], artwork: [String: String], promise: Promise) in
      let data = try JSONSerialization.data(withJSONObject: snapshot)
      let decoded = try JSONDecoder().decode(SurfaceSnapshot.self, from: data)
      SurfaceStore.shared.write(decoded, artwork: artwork.compactMapValues(URL.init(string:))) { promise.resolve() }
    }

    AsyncFunction("donate") { (item: [String: Any]) in
      Task { @MainActor in SquirmyIntentsHost.donate(item) }
    }

    AsyncFunction("setMediaSuggestions") { (items: [[String: Any]], promise: Promise) in
      MediaSuggestionsController.shared.setSuggestions(items) { promise.resolve() }
    }

    AsyncFunction("donateMediaSuggestion") { (item: [String: Any], promise: Promise) in
      MediaSuggestionsController.shared.donate(item) { promise.resolve() }
    }

    AsyncFunction("clearMediaSuggestions") { (promise: Promise) in
      MediaSuggestionsController.shared.clear { promise.resolve() }
    }

    AsyncFunction("clearMusicMemory") {
      Task { @MainActor in SquirmyIntentsHost.clearMusicMemory() }
    }

    /// The downloads' progress, or null when none are running.
    AsyncFunction("setDownloadActivity") { (state: [String: Any]?) async throws in
      #if canImport(ActivityKit)
      let content = try state.map { state in
        try JSONDecoder().decode(DownloadActivityAttributes.ContentState.self, from: JSONSerialization.data(withJSONObject: state))
      }
      // The extension that draws it needs iOS 17.
      if #available(iOS 17.0, *) { await DownloadActivityController.shared.update(content) }
      #endif
    }

    OnDestroy {
      Task { @MainActor in
        SquirmyIntentBridge.shared.stopListening()
        SquirmyIntentBridge.shared.resetURLHandler()
      }
    }
  }
}
