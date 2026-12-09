import AppIntents
import ImageIO
import RelevanceKit
import SwiftUI
import WidgetKit

@main
struct SquirmyWidgetBundle: WidgetBundle {
  var body: some Widget {
    NowPlayingWidget()
    SquirmyLauncherWidget()
    PlayPauseControl()
  }
}

/// When what Squirmy plays matters most: while a song plays, with headphones on, during a workout.
enum NowPlayingRelevance {
  static func contexts(for song: SharedNowPlaying, at date: Date = .now) -> [RelevantContext] {
    var contexts: [RelevantContext] = [.hardware(headphones: .connected), .fitness(.workoutActive)]
    let end: Date
    switch song.displayState(at: date) {
    case .playing(let interval, _): end = interval.upperBound
    case .paused, .playingUnknownDuration: end = date.addingTimeInterval(15 * 60)
    case .idle, .expiredRemote: return contexts
    }
    contexts.append(.date(interval: DateInterval(start: date, end: end), kind: .default))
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
    let entry = currentEntry(for: context.family)
    // The gallery shows a song even before anything played.
    completion(context.isPreview && entry.nowPlaying == nil ? .sample : entry)
  }

  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<NowPlayingWidgetEntry>) -> Void) {
    let entry = currentEntry(for: context.family)
    switch entry.displayState {
    case .playing(let interval, _):
      let end = interval.upperBound
      let next = NowPlayingWidgetEntry(date: end, nowPlaying: entry.nowPlaying, artwork: entry.artwork)
      let policy: TimelineReloadPolicy = entry.nowPlaying?.playsHere == true ? .never : .after(end.addingTimeInterval(60))
      completion(Timeline(entries: [entry, next], policy: policy))
    case .expiredRemote:
      completion(Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(60))))
    case .idle, .paused, .playingUnknownDuration:
      completion(Timeline(entries: [entry], policy: .never))
    }
  }

  private func currentEntry(for family: WidgetFamily) -> NowPlayingWidgetEntry {
    let song = SquirmyShared.readNowPlaying()
    let drawsCover = family == .accessoryCircular || family == .accessoryRectangular
    let artwork = drawsCover && song?.hasArtwork == true ? SquirmyShared.nowPlayingArtworkURL.flatMap(thumbnail) : nil
    return NowPlayingWidgetEntry(date: .now, nowPlaying: song, artwork: artwork)
  }

  /// Decode just the complication-sized thumbnail, once for the whole timeline.
  private func thumbnail(at url: URL) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 100,
      kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }

  /**
   * The Smart Stack brings the widget up by itself when it matters (`NowPlayingRelevance`), as
   * Apple's Now Playing does, whether or not the wearer added it. The one widget that declares
   * relevance, so the stack never offers Squirmy twice. Nothing before anything has played.
   */
  func relevance() async -> WidgetRelevance<Void> {
    guard let song = SquirmyShared.readNowPlaying() else { return WidgetRelevance([]) }
    return WidgetRelevance(NowPlayingRelevance.contexts(for: song).map { WidgetRelevanceAttribute(context: $0) })
  }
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
    func currentValue() async throws -> Bool { SquirmyShared.readNowPlaying()?.displayState(at: .now).isPlaying ?? false }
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
