import SwiftUI
import WidgetKit

/*
 * The widgets' faces, shared with the app so a DEBUG gallery can show them (Settings › Widget
 * gallery). The widget extension draws them from `SharedNowPlaying`; nothing here reads the app.
 */

/// What a Now Playing widget shows at `date`.
struct NowPlayingWidgetEntry: TimelineEntry, Sendable {
  let date: Date
  let nowPlaying: SharedNowPlaying?
  /// Prepared once by the provider, shared by both timeline entries.
  let artwork: CGImage?

  var displayState: SharedNowPlaying.DisplayState { nowPlaying?.displayState(at: date) ?? .idle }

  var relevance: TimelineEntryRelevance? {
    switch displayState {
    case .idle: TimelineEntryRelevance(score: 0)
    case .playing(let interval, _): TimelineEntryRelevance(score: 100, duration: interval.upperBound.timeIntervalSince(date))
    case .playingUnknownDuration: TimelineEntryRelevance(score: 100)
    case .paused, .expiredRemote: TimelineEntryRelevance(score: 10, duration: 15 * 60)
    }
  }

  /// For the widget gallery and placeholders: a made-up song, part way through.
  static var sample: NowPlayingWidgetEntry {
    let date = Date.now
    return NowPlayingWidgetEntry(
      date: date,
      nowPlaying: SharedNowPlaying(
        title: "Tidepools", artist: "Fennel Moon", album: "Low Light", playing: true, playsHere: true, deviceName: nil,
        durationMs: 214_000, positionMs: 81_000, anchorAt: date, color: "#6F5BD6", hasArtwork: false
      ),
      artwork: nil
    )
  }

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
    Face(entry: entry, family: family)
      .privacySensitive()
      .widgetURL(entry.nowPlaying == nil ? nil : URL(string: "squirmy-watch://now-playing"))
  }

  /// Redact the complete face, including the curved widget label, VoiceOver description and backdrop.
  private struct Face: View {
    let entry: NowPlayingWidgetEntry
    let family: WidgetFamily
    @Environment(\.redactionReasons) private var redaction

    var body: some View {
      let hidden = redaction.contains(.privacy)
      Group {
        if hidden {
          content(for: .empty, emptySubtitle: "Now Playing").unredacted()
        } else {
          content(for: entry, emptySubtitle: "Nothing playing")
        }
      }
      .containerBackground(for: .widget) { WidgetBackdrop(color: hidden ? nil : entry.nowPlaying?.color) }
    }

    @ViewBuilder
    private func content(for entry: NowPlayingWidgetEntry, emptySubtitle: LocalizedStringKey) -> some View {
      switch family {
      case .accessoryCircular: NowPlayingCircular(entry: entry)
      case .accessoryCorner: NowPlayingCorner(entry: entry)
      case .accessoryInline: NowPlayingInline(entry: entry)
      default: NowPlayingRectangular(entry: entry, emptySubtitle: emptySubtitle)
      }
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
  let emptySubtitle: LocalizedStringKey

  var body: some View {
    if let song = entry.nowPlaying {
      let state = entry.displayState
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 5) {
          WidgetCover(artwork: entry.artwork, color: song.color, size: 32, dimmed: false)
          ViewThatFits(in: .vertical) {
            VStack(alignment: .leading, spacing: 0) {
              title(song.title)
              Text(song.artist).font(.footnote).foregroundStyle(.secondary)
            }
            title(song.title)
          }
          .lineLimit(1)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("\(song.title), \(song.artist)")
          PlayPauseWidgetButton(playing: state.isPlaying)
        }
        SongProgress(state: state, device: song.playsHere ? nil : song.deviceName ?? "Another device")
          .fixedSize(horizontal: false, vertical: true)
      }
      .accessibilityElement(children: .contain)
    } else {
      HStack(spacing: 6) {
        WormCircle().frame(width: 32, height: 32).accessibilityHidden(true)
        ViewThatFits(in: .vertical) {
          VStack(alignment: .leading, spacing: 0) {
            title("Squirmy")
            Text(emptySubtitle).font(.footnote).foregroundStyle(.secondary)
          }
          Text(emptySubtitle).font(.headline).widgetAccentable()
        }
        .lineLimit(1)
        Spacer(minLength: 0)
      }
    }
  }

  private func title(_ name: String) -> some View {
    Text(name).font(.headline).widgetAccentable()
  }
}

/// Only a known, playing track gets a timer. Status text takes its natural line height.
private struct SongProgress: View {
  let state: SharedNowPlaying.DisplayState
  let device: String?

  var body: some View {
    HStack(spacing: 4) {
      if device != nil {
        Image(systemName: "airplayaudio")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
          .accessibilityHidden(true)
      }
      switch state {
      case .playing(let interval, _):
        ProgressView(timerInterval: interval, countsDown: false) {
          EmptyView()
        } currentValueLabel: {
          EmptyView()
        }
        .progressViewStyle(.linear)
        .frame(height: 6)
        .tint(WidgetColors.accent)
        .widgetAccentable()
        .accessibilityLabel(device.map { "Playing on \($0)" } ?? "Playing")
      case .playingUnknownDuration:
        Text(device.map { "Playing on \($0)" } ?? "Playing")
      case .expiredRemote:
        Text(device.map { "Last on \($0)" } ?? "Progress unknown")
      case .paused:
        Text(device ?? "Paused")
          .accessibilityLabel(device.map { "Paused on \($0)" } ?? "Paused")
      case .idle:
        EmptyView()
      }
    }
    .font(.caption2.weight(.semibold))
    .foregroundStyle(.secondary)
    .lineLimit(1)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct NowPlayingCircular: View {
  let entry: NowPlayingWidgetEntry

  var body: some View {
    if let song = entry.nowPlaying {
      let state = entry.displayState
      ZStack {
        AccessoryWidgetBackground()
        switch state {
        case .playing(let interval, _):
          ProgressView(timerInterval: interval, countsDown: false) {
            EmptyView()
          } currentValueLabel: {
            EmptyView()
          }
          .progressViewStyle(.circular)
          .tint(WidgetColors.accent)
          .widgetAccentable()
        case .paused(let fraction?):
          ProgressView(value: fraction)
            .progressViewStyle(.circular)
            .tint(.white.opacity(0.45))
        default:
          EmptyView()
        }
        WidgetCover(artwork: entry.artwork, color: song.color, size: nil, dimmed: !state.isPlaying)
          .clipShape(Circle())
          .padding(7)
        if !state.isPlaying {
          Image(systemName: "pause.fill")
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(.white)
            .shadow(color: .black.opacity(0.5), radius: 2)
        }
      }
      .accessibilityElement()
      .accessibilityLabel("\(song.title), \(song.artist)")
      .accessibilityValue(state == .expiredRemote ? "Progress unknown" : state.isPlaying ? "Playing" : "Paused")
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
    Image(systemName: song == nil ? "music.note" : entry.displayState.isPlaying ? "waveform" : "pause.fill")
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
      Label("\(song.title) · \(song.artist)", systemImage: entry.displayState.isPlaying ? "music.note" : "pause.fill")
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
  let artwork: CGImage?
  let color: String?
  /// nil fills what it is given.
  let size: CGFloat?
  let dimmed: Bool

  var body: some View {
    Group {
      if let artwork {
        Image(decorative: artwork, scale: 1)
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
