import AppIntents
import SwiftUI
import WidgetKit

struct NowPlayingEntry: TimelineEntry {
  let date: Date
  let signedIn: Bool
  let item: SurfaceNowPlaying?
  /// The song is playing at `date`, as far as the app last said. A song that should have ended
  /// with no word from the app since (it was closed) shows as stopped.
  let live: Bool

  var cover: UIImage? { WidgetArtwork.image(item?.artwork) }

  /// When the song started and ends, at the position the app last gave.
  var span: ClosedRange<Date>? {
    guard let item,
          item.durationMs.isFinite, item.positionMs.isFinite, item.anchorAt.isFinite,
          item.durationMs > 0 else { return nil }
    let start = Date(timeIntervalSince1970: (item.anchorAt - item.positionMs) / 1000)
    return start...start.addingTimeInterval(item.durationMs / 1000)
  }

  var progress: Double {
    guard let item,
          item.durationMs.isFinite, item.positionMs.isFinite, item.anchorAt.isFinite,
          item.durationMs > 0 else { return 0 }
    // Once a live song reaches its timeline end entry (`item.playing && !live`), settle at the
    // elapsed position (1.0) rather than jumping backwards to the stale anchor position.
    let positionMs: Double
    if item.playing && !live {
      positionMs = (date.timeIntervalSince1970 * 1000 - item.anchorAt) + item.positionMs
    } else {
      positionMs = item.positionMs
    }
    return min(1, max(0, positionMs / item.durationMs))
  }

  static var sample: NowPlayingEntry {
    NowPlayingEntry(
      date: Date(), signedIn: true,
      item: SurfaceNowPlaying(title: "Song Title", artist: "Artist", album: "Album", artwork: nil, color: "#5B4F9A",
                              playing: true, positionMs: 60_000, anchorAt: Date().timeIntervalSince1970 * 1000,
                              durationMs: 200_000, device: nil),
      live: true
    )
  }
}

struct NowPlayingProvider: TimelineProvider {
  /// How long past a song's end it still shows as playing, in case the app is a little late.
  private static let grace: TimeInterval = 30

  func placeholder(in context: Context) -> NowPlayingEntry { .sample }

  func getSnapshot(in context: Context, completion: @escaping (NowPlayingEntry) -> Void) {
    let snapshot = SurfacePaths.read()
    completion(context.isPreview && snapshot?.nowPlaying == nil ? .sample : Self.entries(snapshot, now: Date())[0])
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<NowPlayingEntry>) -> Void) {
    // The app reloads the widget when the song or its state changes; nothing to poll.
    completion(Timeline(entries: Self.entries(SurfacePaths.read(), now: Date()), policy: .never))
  }

  static func entries(_ snapshot: SurfaceSnapshot?, now: Date) -> [NowPlayingEntry] {
    let signedIn = snapshot?.signedIn ?? false
    let entry = { (date: Date, live: Bool) in NowPlayingEntry(date: date, signedIn: signedIn, item: snapshot?.nowPlaying, live: live) }
    guard let item = snapshot?.nowPlaying, item.playing else { return [entry(now, false)] }
    guard item.durationMs.isFinite, item.positionMs.isFinite, item.anchorAt.isFinite, item.durationMs > 0 else {
      return [entry(now, true)]
    }
    let ends = Date(timeIntervalSince1970: (item.anchorAt + item.durationMs - item.positionMs) / 1000).addingTimeInterval(grace)
    return ends <= now ? [entry(now, false)] : [entry(now, true), entry(ends, false)]
  }
}

struct NowPlayingWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "NowPlaying", provider: NowPlayingProvider()) { entry in
      NowPlayingView(entry: entry)
    }
    .configurationDisplayName("Now Playing")
    .description("What’s playing in Squirmy, on this device or another one, with its controls.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    .contentMarginsDisabled()
  }
}

struct NowPlayingView: View {
  let entry: NowPlayingEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var rendering
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    content
      .widgetURL(WidgetLinks.nowPlaying ?? WidgetLinks.home)
  }

  @ViewBuilder
  private var content: some View {
    switch family {
    case .accessoryInline: inline
    case .accessoryCircular: circular
    case .accessoryRectangular: rectangular
    case .systemMedium: medium
    default: small
    }
  }

  // MARK: Home Screen

  private var small: some View {
    let coverSize: CGFloat = entry.item?.device == nil ? 54 : 50
    return VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 6) {
        CoverView(image: entry.cover, color: entry.item?.color, symbol: "music.note", radius: 10, symbolSize: 22)
          .frame(width: coverSize, height: coverSize)
          .shadow(color: .black.opacity(0.18), radius: 4, y: 2)
        Spacer(minLength: 4)
        if entry.item != nil {
          playButton(visualSize: 34, hitSize: 40)
        }
      }
      Spacer(minLength: 4)
      titles(lines: 1)
      if entry.item != nil {
        progress
          .padding(.top, 6)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(12)
    .dynamicTypeSize(...DynamicTypeSize.large)
    .foregroundStyle(text)
    .widgetBackground { background }
  }

  private var medium: some View {
    HStack(alignment: .center, spacing: 14) {
      CoverView(image: entry.cover, color: entry.item?.color, symbol: "music.note", radius: 12, symbolSize: 32)
        .frame(maxHeight: .infinity)
        .shadow(color: .black.opacity(0.18), radius: 6, y: 3)
      VStack(alignment: .leading, spacing: 0) {
        titles(lines: entry.item?.device == nil ? 2 : 1)
        Spacer(minLength: 6)
        if entry.item != nil {
          progress
          HStack(spacing: 0) {
            Button(intent: PreviousTrackIntent()) { control("backward.fill", size: 20) }
              .accessibilityLabel("Previous Song")
            Spacer(minLength: 0)
            playButton(visualSize: 40, hitSize: 44)
            Spacer(minLength: 0)
            Button(intent: NextTrackIntent()) { control("forward.fill", size: 20) }
              .accessibilityLabel("Next Song")
          }
          .buttonStyle(.plain)
          .padding(.top, 6)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .padding(14)
    .dynamicTypeSize(...DynamicTypeSize.large)
    .foregroundStyle(text)
    .widgetBackground { background }
  }

  @ViewBuilder
  private func titles(lines: Int) -> some View {
    if !entry.signedIn {
      Text("Open Squirmy to sign in")
        .font(.subheadline.weight(.semibold))
        .lineLimit(2)
    } else if let item = entry.item {
      VStack(alignment: .leading, spacing: 2) {
        if let device = item.device {
          Label(device, systemImage: "hifispeaker.fill")
            .font(.caption2.weight(.semibold))
            .lineLimit(1)
            .opacity(0.8)
        }
        Text(item.title)
          .font(.subheadline.weight(.semibold))
          .lineLimit(lines)
        if let artist = item.artist {
          Text(artist)
            .font(.caption)
            .lineLimit(1)
            .opacity(0.75)
        }
      }
      .id("\(item.title)\u{0}\(item.artist ?? "")\u{0}\(item.device ?? "")")
      .contentTransition(.identity)
    } else {
      VStack(alignment: .leading, spacing: 2) {
        Text("Not Playing").font(.subheadline.weight(.semibold))
        Text("Squirmy").font(.caption).opacity(0.75)
      }
    }
  }

  @ViewBuilder
  private var progress: some View {
    Group {
      if entry.live, let span = entry.span {
        ProgressView(timerInterval: span, countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() })
          .progressViewStyle(.linear)
          .labelsHidden()
          .tint(text)
      } else {
        ProgressView(value: entry.progress)
          .progressViewStyle(.linear)
          .labelsHidden()
          .tint(text)
      }
    }
    .frame(height: 6)
  }

  private func playButton(visualSize: CGFloat, hitSize: CGFloat) -> some View {
    let icon = Image(systemName: entry.live ? "pause.fill" : "play.fill")
      .id(entry.live)
      .contentTransition(.identity)
      .font(.system(size: visualSize * 0.5, weight: .semibold))
      .frame(width: visualSize, height: visualSize)
      .background(Circle().fill(text.opacity(0.16)))
      .frame(minWidth: hitSize, minHeight: hitSize)
      .contentShape(Circle())
    return Group {
      if entry.live {
        Button(intent: PauseIntent()) { icon }
      } else {
        Button(intent: ResumeIntent()) { icon }
      }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(entry.live ? "Pause" : "Play")
  }

  private func control(_ symbol: String, size: CGFloat) -> some View {
    Image(systemName: symbol)
      .font(.system(size: size, weight: .semibold))
      .frame(minWidth: 40, minHeight: 40)
      .contentShape(Rectangle())
  }

  /// The cover's color, deeper in Dark Mode, so the widget takes the music's look as Apple Music's does.
  private var background: some View {
    ZStack {
      if let color = Color(hex: entry.item?.color) {
        color
        Color.black.opacity(backgroundOverlayOpacity(forHex: entry.item?.color, scheme: scheme))
      } else {
        Color(uiColor: .secondarySystemBackground)
      }
    }
  }

  private var text: Color {
    guard rendering == .fullColor else { return .primary }
    return preferredForeground(forHex: entry.item?.color, scheme: scheme) ?? .primary
  }

  // MARK: Lock Screen

  private var rectangular: some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 1) {
        if let item = entry.item {
          Label(item.device ?? "Squirmy", systemImage: item.device == nil ? "waveform" : "hifispeaker.fill")
            .font(.caption2.weight(.semibold))
            .widgetAccentable()
            .lineLimit(1)
          Text(item.title).font(.headline).lineLimit(1)
          if let artist = item.artist { Text(artist).font(.caption).lineLimit(1).foregroundStyle(.secondary) }
        } else {
          Label("Squirmy", systemImage: "waveform").font(.caption2.weight(.semibold)).widgetAccentable()
          Text(entry.signedIn ? "Not Playing" : "Open to sign in").font(.headline).lineLimit(1)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if entry.item != nil {
        let icon = Image(systemName: entry.live ? "pause.fill" : "play.fill")
          .id(entry.live)
          .contentTransition(.identity)
          .font(.title3)
          .frame(minWidth: 40, minHeight: 40)
          .contentShape(Rectangle())
        Group {
          if entry.live {
            Button(intent: PauseIntent()) { icon }
          } else {
            Button(intent: ResumeIntent()) { icon }
          }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(entry.live ? "Pause" : "Play")
      }
    }
    .widgetBackground { Color.clear }
  }

  private var circular: some View {
    Group {
      if entry.item != nil {
        let ring = ZStack {
          if entry.live, let span = entry.span {
            ProgressView(timerInterval: span, countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() })
              .progressViewStyle(.circular)
              .labelsHidden()
          } else {
            Gauge(value: entry.progress, in: 0...1) {
              EmptyView()
            }
            .gaugeStyle(.accessoryCircularCapacity)
          }
          Image(systemName: entry.live ? "pause.fill" : "play.fill")
            .id(entry.live)
            .contentTransition(.identity)
            .font(.title3.weight(.semibold))
            .widgetAccentable()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Circle())
        Group {
          if entry.live {
            Button(intent: PauseIntent()) { ring }
          } else {
            Button(intent: ResumeIntent()) { ring }
          }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(entry.live ? "Pause" : "Play")
      } else {
        Image(systemName: "music.note")
          .font(.title3.weight(.semibold))
          .widgetAccentable()
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .accessibilityLabel("Open Squirmy")
      }
    }
    .widgetBackground {
      if entry.item != nil && !entry.live {
        // `Gauge(.accessoryCircularCapacity)` draws its own circular backing plate.
        Color.clear
      } else {
        AccessoryWidgetBackground()
      }
    }
  }

  private var inline: some View {
    Group {
      if let item = entry.item {
        Label([item.title, item.artist].compactMap { $0 }.joined(separator: " · "), systemImage: entry.live ? "play.fill" : "pause.fill")
      } else {
        Label("Squirmy", systemImage: "music.note")
      }
    }
    .widgetBackground { Color.clear }
  }
}
