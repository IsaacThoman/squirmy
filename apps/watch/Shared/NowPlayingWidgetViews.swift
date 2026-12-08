import ImageIO
import SwiftUI
import WidgetKit

/*
 * The widgets' faces, shared with the app so a DEBUG gallery can show them (Settings › Widget
 * gallery). The widget extension draws them from `SharedNowPlaying`; nothing here reads the app.
 */

/// What a Now Playing widget shows at `date`.
struct NowPlayingWidgetEntry: TimelineEntry, Sendable {
  let date: Date
  private(set) var nowPlaying: SharedNowPlaying?
  /// The cover's JPEG, when the app saved it.
  let artwork: Data?
  /// The song should have ended by `date` and the app has not said what followed (it may be
  /// suspended while another device plays): the progress is no longer known.
  var ended = false

  var relevance: TimelineEntryRelevance? { Self.relevance(of: nowPlaying) }

  static func current(at date: Date = .now) -> NowPlayingWidgetEntry {
    let nowPlaying = SquirmyShared.readNowPlaying()
    let artwork = nowPlaying?.hasArtwork == true ? SquirmyShared.nowPlayingArtworkURL.flatMap { try? Data(contentsOf: $0) } : nil
    var entry = NowPlayingWidgetEntry(date: date, nowPlaying: nowPlaying, artwork: artwork)
    if nowPlaying?.interval.map({ $0.upperBound <= date }) == true { entry.markEnded() }
    return entry
  }

  /**
   * The song's end has passed and the app has not said what followed. Playing elsewhere, the
   * device may have moved on while this app sleeps: the progress is unknown. Playing on this
   * watch, the app would have said, so it stopped (it was closed or crashed): the song shows
   * paused, with a play button that resumes it.
   */
  mutating func markEnded() {
    ended = true
    if let song = nowPlaying, song.playing, song.playsHere {
      var stopped = song
      stopped.playing = false
      stopped.positionMs = Double(song.durationMs)
      nowPlaying = stopped
    }
  }

  /// The Smart Stack brings it up while music plays, and lets it sink once paused for a while.
  private static func relevance(of nowPlaying: SharedNowPlaying?) -> TimelineEntryRelevance? {
    guard let nowPlaying else { return TimelineEntryRelevance(score: 0) }
    if let interval = nowPlaying.interval {
      return TimelineEntryRelevance(score: 100, duration: max(60, interval.upperBound.timeIntervalSinceNow))
    }
    return TimelineEntryRelevance(score: 10, duration: 15 * 60)
  }

  /// For the widget gallery and placeholders: a made-up song, part way through.
  static let sample = NowPlayingWidgetEntry(
    date: .now,
    nowPlaying: SharedNowPlaying(
      title: "Tidepools", artist: "Fennel Moon", album: "Low Light", playing: true, playsHere: true, deviceName: nil,
      durationMs: 214_000, positionMs: 81_000, anchorAt: .now, color: "#6F5BD6", hasArtwork: false
    ),
    artwork: nil
  )

  static let empty = NowPlayingWidgetEntry(date: .now, nowPlaying: nil, artwork: nil)
}

/// The song playing: cover, title and artist, its progress and a play or pause button; Squirmy's worm when nothing plays.
struct NowPlayingWidgetView: View {
  let entry: NowPlayingWidgetEntry
  /// Set by the DEBUG gallery, which is not on a face; on one the system's family is used.
  var familyOverride: WidgetFamily?
  @Environment(\.widgetFamily) private var systemFamily
  private var family: WidgetFamily { familyOverride ?? systemFamily }

  var body: some View {
    content
      .widgetURL(entry.nowPlaying == nil ? nil : URL(string: "squirmy-watch://now-playing"))
      .containerBackground(for: .widget) { WidgetBackdrop(color: entry.nowPlaying?.color) }
  }

  @ViewBuilder
  private var content: some View {
    switch family {
    case .accessoryCircular: NowPlayingCircular(entry: entry)
    case .accessoryCorner: NowPlayingCorner(entry: entry)
    case .accessoryInline: NowPlayingInline(entry: entry)
    default: NowPlayingRectangular(entry: entry)
    }
  }
}

/// The worm, as Squirmy's launcher: a round app icon on the face.
struct LauncherWidgetView: View {
  var familyOverride: WidgetFamily?
  @Environment(\.widgetFamily) private var systemFamily
  private var family: WidgetFamily { familyOverride ?? systemFamily }

  var body: some View {
    Group {
      switch family {
      case .accessoryCorner:
        Image(systemName: "music.note")
          .font(.system(size: 22, weight: .semibold))
          .widgetAccentable()
          .widgetLabel("Squirmy")
      default:
        WormCircle()
      }
    }
    .containerBackground(for: .widget) { Color.black }
    .accessibilityLabel("Squirmy")
  }
}

// MARK: Families

private struct NowPlayingRectangular: View {
  let entry: NowPlayingWidgetEntry

  var body: some View {
    if let song = entry.nowPlaying {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 8) {
          WidgetCover(artwork: entry.artwork, color: song.color, size: 38, dimmed: false)
            .privacySensitive()
          // What is playing is the wearer's own: hidden when the watch is locked, as the player's is.
          VStack(alignment: .leading, spacing: 0) {
            Text(song.title)
              .font(.headline)
              .lineLimit(1)
              .widgetAccentable()
            Text(song.artist)
              .font(.footnote)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
          .privacySensitive()
          Spacer(minLength: 0)
        }
        HStack(spacing: 8) {
          SongProgress(song: song, ended: entry.ended)
          PlayPauseWidgetButton(playing: song.playing)
        }
      }
      .accessibilityElement(children: .contain)
    } else {
      HStack(spacing: 8) {
        WormCircle().frame(width: 36, height: 36)
        VStack(alignment: .leading, spacing: 0) {
          Text("Squirmy").font(.headline).widgetAccentable()
          Text("Nothing playing").font(.footnote).foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
      }
    }
  }
}

/// A bar that fills as the song plays (the system runs it), or where it paused and on which device.
private struct SongProgress: View {
  let song: SharedNowPlaying
  let ended: Bool

  var body: some View {
    HStack(spacing: 5) {
      if !song.playsHere {
        Image(systemName: "airplayaudio")
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(.secondary)
          .accessibilityHidden(true)
      }
      if let interval = song.interval, !ended {
        ProgressView(timerInterval: interval, countsDown: false) {
          EmptyView()
        } currentValueLabel: {
          EmptyView()
        }
        .progressViewStyle(.linear)
        .tint(WidgetColors.accent)
        .widgetAccentable()
      } else {
        Text(pausedLine)
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
          .lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, minHeight: 10, maxHeight: 10, alignment: .leading)
    .accessibilityLabel(song.playing ? "Playing" : song.playsHere ? "Paused" : "Paused on \(song.deviceName ?? "another device")")
  }

  /// Paused here, or the device it waits on (the AirPlay glyph and the play button say the rest).
  private var pausedLine: String {
    if ended && song.playing { return song.deviceName ?? "Another device" }
    guard let device = song.deviceName, !song.playsHere else { return "Paused" }
    return device
  }
}

private struct NowPlayingCircular: View {
  let entry: NowPlayingWidgetEntry

  var body: some View {
    if let song = entry.nowPlaying {
      ZStack {
        AccessoryWidgetBackground()
        if let interval = song.interval, !entry.ended {
          ProgressView(timerInterval: interval, countsDown: false) {
            EmptyView()
          } currentValueLabel: {
            EmptyView()
          }
          .progressViewStyle(.circular)
          .tint(WidgetColors.accent)
          .widgetAccentable()
        } else {
          ProgressView(value: song.fraction)
            .progressViewStyle(.circular)
            .tint(.white.opacity(0.45))
        }
        WidgetCover(artwork: entry.artwork, color: song.color, size: nil, dimmed: !song.playing)
          .clipShape(Circle())
          .padding(7)
        if !song.playing {
          Image(systemName: "pause.fill")
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(.white)
            .shadow(color: .black.opacity(0.5), radius: 2)
        }
      }
      .accessibilityElement()
      .accessibilityLabel("\(song.title), \(song.artist)")
      .accessibilityValue(song.playing ? "Playing" : "Paused")
    } else {
      WormCircle()
    }
  }
}

private struct NowPlayingCorner: View {
  let entry: NowPlayingWidgetEntry

  var body: some View {
    let song = entry.nowPlaying
    // The glyph says what happens, the curved label names the song (Squirmy when nothing plays).
    Image(systemName: song == nil ? "music.note" : song!.playing ? "waveform" : "pause.fill")
      .font(.system(size: 22, weight: .semibold))
      .widgetAccentable()
      .widgetLabel(song?.title ?? "Squirmy")
      .accessibilityLabel(song.map { "\($0.title), \($0.artist)" } ?? "Squirmy")
  }
}

private struct NowPlayingInline: View {
  let entry: NowPlayingWidgetEntry

  var body: some View {
    if let song = entry.nowPlaying {
      Label("\(song.title) · \(song.artist)", systemImage: song.playing ? "music.note" : "pause.fill")
    } else {
      Label("Squirmy", systemImage: "music.note")
    }
  }
}

// MARK: Pieces

/// The play or pause button, which runs in the app (see `PlayPauseIntent`).
private struct PlayPauseWidgetButton: View {
  let playing: Bool

  var body: some View {
    Button(intent: PlayPauseIntent(play: !playing)) {
      Image(systemName: playing ? "pause.fill" : "play.fill")
        .font(.system(size: 13, weight: .bold))
        .frame(width: 28, height: 28)
        .background(.white.opacity(0.16), in: Circle())
        .widgetAccentable()
    }
    .buttonStyle(.plain)
    .accessibilityLabel(playing ? "Pause" : "Play")
  }
}

/// The cover, or its colour with a note while the image is not saved yet. Desaturated on tinted faces.
private struct WidgetCover: View {
  let artwork: Data?
  let color: String?
  /// nil fills what it is given.
  let size: CGFloat?
  let dimmed: Bool

  var body: some View {
    Group {
      if let artwork, let image = Self.thumbnail(artwork) {
        Image(uiImage: image)
          .resizable()
          .widgetAccentedRenderingMode(.desaturated)
          .aspectRatio(contentMode: .fill)
      } else {
        ZStack {
          LinearGradient(colors: [WidgetColors.hex(color) ?? WidgetColors.violet, .black.opacity(0.6)], startPoint: .topLeading, endPoint: .bottomTrailing)
          Image(systemName: "music.note")
            .font(.system(size: (size ?? 30) * 0.42, weight: .semibold))
            .foregroundStyle(.white.opacity(0.85))
        }
      }
    }
    .frame(width: size, height: size)
    .clipShape(RoundedRectangle(cornerRadius: (size ?? 30) * 0.2, style: .continuous))
    .opacity(dimmed ? 0.55 : 1)
    .accessibilityHidden(true)
  }

  /// The cover at most 100 pixels across: complications refuse larger images (about 122 for a circular one).
  static func thumbnail(_ data: Data) -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 100, kCGImageSourceCreateThumbnailWithTransform: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
  }
}

/// The worm in a circle, as a round app icon.
private struct WormCircle: View {
  var body: some View {
    Image("WormMark")
      .resizable()
      .widgetAccentedRenderingMode(.accentedDesaturated)
      .aspectRatio(contentMode: .fill)
      .clipShape(Circle())
      .accessibilityLabel("Squirmy")
  }
}

/// The Smart Stack's backdrop: the cover's colour fading to black (faces drop it).
private struct WidgetBackdrop: View {
  let color: String?

  var body: some View {
    LinearGradient(
      colors: [(WidgetColors.hex(color) ?? WidgetColors.violet).opacity(0.55), .black.opacity(0.9)],
      startPoint: .topLeading, endPoint: .bottomTrailing
    )
  }
}

enum WidgetColors {
  static let accent = Color(red: 0xCB / 255, green: 0xC1 / 255, blue: 0xFF / 255)
  static let violet = Color(red: 0x8F / 255, green: 0x86 / 255, blue: 0xE0 / 255)

  /// `#rrggbb` as a colour.
  static func hex(_ text: String?) -> Color? {
    guard let text, text.hasPrefix("#"), text.count == 7, let value = UInt32(text.dropFirst(), radix: 16) else { return nil }
    return Color(red: Double(value >> 16 & 0xFF) / 255, green: Double(value >> 8 & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
  }
}

extension SharedNowPlaying {
  /// How far through the song it paused, 0...1.
  var fraction: Double {
    guard durationMs > 0 else { return 0 }
    return min(1, max(0, positionMs / Double(durationMs)))
  }
}
