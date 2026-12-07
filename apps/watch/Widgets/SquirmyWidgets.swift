import AppIntents
import RelevanceKit
import SwiftUI
import WidgetKit

@main
struct SquirmyWidgetBundle: WidgetBundle {
  var body: some Widget {
    NowPlayingWidget()
    NowPlayingSuggestion()
    SquirmyLauncherWidget()
    PlayPauseControl()
  }
}

/// When what Squirmy plays matters most: while a song plays, with headphones on, during a workout.
enum NowPlayingRelevance {
  static func contexts() -> [RelevantContext] {
    var contexts: [RelevantContext] = [.hardware(headphones: .connected), .fitness(.workoutActive)]
    if let song = SquirmyShared.readNowPlaying() {
      // Until the song ends while it plays; for a quarter of an hour once paused.
      let end = song.interval.map { max($0.upperBound, .now.addingTimeInterval(60)) } ?? .now.addingTimeInterval(15 * 60)
      contexts.append(.date(interval: DateInterval(start: .now, end: end), kind: .default))
    }
    return contexts
  }
}

// MARK: Now Playing

/**
 * What plays, for the Smart Stack and every face: cover, title, artist, progress the system runs
 * from the song's start time, and play or pause. The app writes `SharedNowPlaying` and reloads
 * the timelines when the song, play state or device changes (`NowPlayingPublisher`).
 */
struct NowPlayingWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "SquirmyNowPlaying", provider: NowPlayingProvider()) { entry in
      NowPlayingWidgetView(entry: entry)
    }
    .configurationDisplayName("Now Playing")
    .description("What Squirmy plays, with its progress and play or pause.")
    .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryCorner, .accessoryInline])
  }
}

struct NowPlayingProvider: TimelineProvider {
  func placeholder(in context: Context) -> NowPlayingWidgetEntry { .sample }

  func getSnapshot(in context: Context, completion: @escaping @Sendable (NowPlayingWidgetEntry) -> Void) {
    let entry = NowPlayingWidgetEntry.current()
    // The gallery shows a song even before anything played.
    completion(context.isPreview && entry.nowPlaying == nil ? .sample : entry)
  }

  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<NowPlayingWidgetEntry>) -> Void) {
    let entry = NowPlayingWidgetEntry.current()
    guard let end = entry.nowPlaying?.interval?.upperBound else {
      return completion(Timeline(entries: [entry], policy: .never))
    }
    // The app reloads on every change while it runs. If it said nothing by the song's end, the
    // widget stops claiming a position, and looks again a little later.
    var ended = NowPlayingWidgetEntry(date: max(end, .now), nowPlaying: entry.nowPlaying, artwork: entry.artwork)
    ended.markEnded()
    completion(Timeline(entries: [entry, ended], policy: .after(end.addingTimeInterval(60))))
  }

  /// The Smart Stack brings the widget up when it matters (`NowPlayingRelevance`).
  func relevance() async -> WidgetRelevance<Void> {
    WidgetRelevance(NowPlayingRelevance.contexts().map { WidgetRelevanceAttribute(context: $0) })
  }
}

// MARK: Smart Stack suggestion

/**
 * Now Playing as the Smart Stack offers it by itself, without being added: the watch shows it
 * while music plays, with headphones on and during a workout (`NowPlayingRelevance`), as Apple's
 * Now Playing does. The app invalidates its relevance when playback starts or stops.
 */
struct NowPlayingSuggestion: Widget {
  static let kind = "SquirmyNowPlayingSuggestion"

  var body: some WidgetConfiguration {
    RelevanceConfiguration(kind: Self.kind, provider: NowPlayingRelevanceProvider()) { entry in
      NowPlayingWidgetView(entry: entry)
    }
    .configurationDisplayName("Now Playing")
    .description("What Squirmy plays, when it matters.")
    .supportedFamilies([.accessoryRectangular])
  }
}

/// The suggestion has nothing to configure.
struct NowPlayingSuggestionIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Now Playing"
  init() {}
}

extension NowPlayingWidgetEntry: RelevanceEntry {}

struct NowPlayingRelevanceProvider: RelevanceEntriesProvider {
  func relevance() async -> WidgetRelevance<NowPlayingSuggestionIntent> {
    // Nothing to suggest before anything has played.
    guard SquirmyShared.readNowPlaying() != nil else { return WidgetRelevance([]) }
    return WidgetRelevance(NowPlayingRelevance.contexts().map { WidgetRelevanceAttribute(configuration: NowPlayingSuggestionIntent(), context: $0) })
  }

  func entry(configuration: NowPlayingSuggestionIntent, context: Context) async throws -> NowPlayingWidgetEntry {
    let entry = NowPlayingWidgetEntry.current()
    return context.isPreview && entry.nowPlaying == nil ? .sample : entry
  }

  func placeholder(context: Context) -> NowPlayingWidgetEntry { .sample }
}

// MARK: Control

/**
 * Play or pause from Control Center, the Smart Stack's controls or the Action button: a toggle
 * that shows whether Squirmy plays (`SharedNowPlaying`) and runs `PlayPauseControlIntent` in the
 * app. The app reloads it when playback starts or stops.
 */
struct PlayPauseControl: ControlWidget {
  static let kind = "SquirmyPlayPause"

  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: Self.kind, provider: Provider()) { playing in
      ControlWidgetToggle(isOn: playing, action: PlayPauseControlIntent()) {
        Label("Squirmy", systemImage: "music.note")
      } valueLabel: { isOn in
        Label(isOn ? "Playing" : "Paused", systemImage: isOn ? "pause.fill" : "play.fill")
      }
      .tint(Color(red: 0.8, green: 0.76, blue: 1))
    }
    .displayName("Play or pause")
    .description("Plays or pauses what Squirmy plays.")
  }

  struct Provider: ControlValueProvider {
    var previewValue: Bool { false }
    func currentValue() async throws -> Bool { SquirmyShared.readNowPlaying()?.playing ?? false }
  }
}

// MARK: Launcher

/// Squirmy's worm on the face, to open the app.
struct SquirmyLauncherWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "SquirmyLauncher", provider: SquirmyLauncherProvider()) { _ in
      LauncherWidgetView()
    }
    .configurationDisplayName("Squirmy")
    .description("Opens Squirmy.")
    .supportedFamilies([.accessoryCircular, .accessoryCorner])
  }
}

struct SquirmyLauncherEntry: TimelineEntry { let date: Date }

struct SquirmyLauncherProvider: TimelineProvider {
  func placeholder(in context: Context) -> SquirmyLauncherEntry { .init(date: .now) }
  func getSnapshot(in context: Context, completion: @escaping @Sendable (SquirmyLauncherEntry) -> Void) { completion(.init(date: .now)) }
  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<SquirmyLauncherEntry>) -> Void) {
    completion(Timeline(entries: [.init(date: .now)], policy: .never))
  }
}
