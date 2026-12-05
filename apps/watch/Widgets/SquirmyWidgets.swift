import SwiftUI
import WidgetKit

@main
struct SquirmyWidgetBundle: WidgetBundle {
  var body: some Widget {
    NowPlayingWidget()
    SquirmyLauncherWidget()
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
    ended.ended = true
    completion(Timeline(entries: [entry, ended], policy: .after(end.addingTimeInterval(60))))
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
