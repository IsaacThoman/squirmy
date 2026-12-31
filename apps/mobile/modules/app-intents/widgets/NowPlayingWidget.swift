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
      item: SurfaceNowPlaying(title: "Song Title", artist: "Artist", album: "Album", artwork: nil, color: nil,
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
  @Environment(\.showsWidgetContainerBackground) private var showsBackground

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
    default:
      if let item = entry.item, entry.signedIn {
        let cover = entry.cover
        Group {
          if family == .systemMedium { medium(item, cover: cover) } else { small(item, cover: cover) }
        }
        .dynamicTypeSize(...DynamicTypeSize.large)
        .foregroundStyle(text)
      } else {
        WormScene(
          title: entry.signedIn ? "Not Playing" : "Sign In to Squirmy",
          message: entry.signedIn ? "Tap to pick some music." : "Tap to open the app."
        )
      }
    }
  }

  // MARK: Home Screen

  /// False where iOS takes the background away: tinted and clear Home Screens, and StandBy.
  private var staged: Bool { rendering == .fullColor && showsBackground }

  /// The cover is the widget, melting into its own backdrop under the title.
  @ViewBuilder
  private func small(_ item: SurfaceNowPlaying, cover: UIImage?) -> some View {
    let backdrop = Backdrop.image(from: cover)
    // Where the titles start, down the widget: the backdrop is whole from there.
    let edge = item.device == nil ? 0.66 : 0.57
    VStack(alignment: .leading, spacing: 0) {
      if !staged {
        SongCover(image: cover)
          .frame(width: 72, height: 72)
          .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      }
      Spacer(minLength: 0)
      HStack(alignment: .bottom, spacing: 4) {
        titles(item, lines: 1)
          .frame(maxWidth: .infinity, alignment: .leading)
        playButton(size: 24)
          // The glyph lines up with the bar's end; its touch area runs into the margin.
          .padding(.trailing, -10)
          .padding(.bottom, -5)
      }
      progress
        .padding(.top, 8)
    }
    .padding(14)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetBackground {
      SongCover(image: cover)
        .overlay {
          BackdropView(image: backdrop)
            .mask {
              LinearGradient(
                // Eased at both ends, so no line shows where it starts.
                stops: (0...8).map { step in
                  let t = Double(step) / 8
                  return .init(color: .black.opacity(t * t * (3 - 2 * t)), location: edge - 0.26 * (1 - t))
                },
                startPoint: .top, endPoint: .bottom
              )
            }
        }
    }
  }

  /// The cover fills the leading half to the edges; the song and its controls sit on the backdrop beside it.
  private func medium(_ item: SurfaceNowPlaying, cover: UIImage?) -> some View {
    HStack(spacing: 0) {
      SongCover(image: cover)
        .frame(maxHeight: .infinity)
      VStack(alignment: .leading, spacing: 0) {
        titles(item, lines: item.device == nil ? 2 : 1, large: true)
        Spacer(minLength: 6)
        progress
        HStack(spacing: 0) {
          Button(intent: PreviousTrackIntent()) { control("backward.fill") }
            .accessibilityLabel("Previous Song")
          Spacer(minLength: 0)
          playButton(size: 32)
          Spacer(minLength: 0)
          Button(intent: NextTrackIntent()) { control("forward.fill") }
            .accessibilityLabel("Next Song")
        }
        .buttonStyle(.plain)
        .padding(.top, 6)
        .padding(.bottom, -6)
      }
      .padding(16)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
    .widgetBackground { BackdropView(image: Backdrop.image(from: cover)) }
  }

  private func titles(_ item: SurfaceNowPlaying, lines: Int, large: Bool = false) -> some View {
    VStack(alignment: .leading, spacing: large ? 2 : 1) {
      if let device = item.device {
        HStack(spacing: 4) {
          Image(systemName: "hifispeaker.fill")
          Text(device)
        }
        .font(.caption2.weight(.semibold))
        .lineLimit(1)
        .opacity(0.75)
      }
      Text(item.title)
        .font(large ? .headline : .subheadline.weight(.semibold))
        .lineLimit(lines)
      if let artist = item.artist {
        Text(artist)
          .font(large ? .subheadline : .caption)
          .lineLimit(1)
          .opacity(0.75)
      }
    }
    .id("\(item.title)\u{0}\(item.artist ?? "")\u{0}\(item.device ?? "")")
    .contentTransition(.identity)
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
    .frame(height: 4)
  }

  private func playButton(size: CGFloat) -> some View {
    let icon = Image(systemName: entry.live ? "pause.fill" : "play.fill")
      .id(entry.live)
      .contentTransition(.identity)
      .font(.system(size: size, weight: .semibold))
      .frame(width: 44, height: 44)
      .contentShape(Rectangle())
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

  private func control(_ symbol: String) -> some View {
    Image(systemName: symbol)
      .font(.system(size: 20, weight: .semibold))
      .frame(width: 44, height: 44)
      .contentShape(Rectangle())
  }

  /// White on the backdrop, which is dark in both appearances.
  private var text: Color { staged ? .white : .primary }

  // MARK: Lock Screen

  private var rectangular: some View {
    HStack(spacing: 8) {
      if entry.item == nil {
        WormMark(size: 40)
          .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
      }
      VStack(alignment: .leading, spacing: 1) {
        if let item = entry.item {
          if let device = item.device {
            HStack(spacing: 4) {
              Image(systemName: "hifispeaker.fill")
              Text(device)
            }
            .font(.caption2.weight(.semibold))
            .lineLimit(1)
          }
          Text(item.title).font(.headline).widgetAccentable().lineLimit(1)
          if let artist = item.artist { Text(artist).font(.caption).lineLimit(1).foregroundStyle(.secondary) }
          if item.device == nil { progress.padding(.top, 5) }
        } else {
          Text("Squirmy").font(.headline).widgetAccentable()
          Text(entry.signedIn ? "Not Playing" : "Open to Sign In").font(.caption).foregroundStyle(.secondary)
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
        WormMark()
          .clipShape(Circle())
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
