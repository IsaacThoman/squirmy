#if DEBUG
  import SwiftUI
  import WidgetKit

  /**
   * Every widget family, drawn by the widget's own views, in the states a face shows: playing,
   * paused, a long title and nothing playing. For checking what a watch face can't be made to
   * show here (the simulator's face editor never offers an inline slot to Squirmy). DEBUG only;
   * Settings lists it, and `SQUIRMY_ROUTE=settings` reaches it.
   */
  struct WidgetGallery: View {
    private struct Case: Identifiable {
      let name: String
      let entry: NowPlayingWidgetEntry
      var id: String { name }
    }

    private static func entry(title: String, artist: String, playing: Bool) -> NowPlayingWidgetEntry {
      NowPlayingWidgetEntry(
        date: .now,
        nowPlaying: SharedNowPlaying(
          title: title, artist: artist, album: "Low Light", playing: playing, playsHere: true, deviceName: nil,
          durationMs: 214_000, positionMs: 81_000, anchorAt: .now, color: "#6F5BD6", hasArtwork: false
        ),
        artwork: nil
      )
    }

    private let cases = [
      Case(name: "Playing", entry: .sample),
      Case(name: "Paused", entry: entry(title: "Tidepools", artist: "Fennel Moon", playing: false)),
      Case(name: "Long title", entry: entry(title: "The Train Timetable We Kept on the Refrigerator", artist: "Glass Orchard", playing: true)),
      Case(name: "Nothing playing", entry: .empty),
    ]

    var body: some View {
      ScrollView {
        VStack(alignment: .leading, spacing: 10) {
          // At accessibility sizes the bar has no room for the title: it is the first row.
          ContentTitle("Widget gallery")
          family("Inline") { entry in
            NowPlayingWidgetView(entry: entry, familyOverride: .accessoryInline)
              .font(.caption2).lineLimit(1)
              .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
          }
          family("Rectangular") { entry in rectangular(entry) }
          family("Circular") { entry in
            NowPlayingWidgetView(entry: entry, familyOverride: .accessoryCircular).frame(width: 42, height: 42).clipShape(Circle())
          }
          family("Corner") { entry in
            NowPlayingWidgetView(entry: entry, familyOverride: .accessoryCorner).frame(width: 32, height: 32)
          }
          Text("Smart Stack suggestion").font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondary)
          Text("Offered by itself while music plays, with headphones on or in a workout.").font(.caption2).foregroundStyle(Theme.quiet)
          rectangular(cases[0].entry)
          Text("Control").font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondary)
          Text("Control Center and the Action button: plays or pauses.").font(.caption2).foregroundStyle(Theme.quiet)
          HStack(spacing: 10) {
            ControlPreview(playing: true)
            ControlPreview(playing: false)
          }
          Text("Launcher").font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondary)
          HStack {
            LauncherWidgetView(familyOverride: .accessoryCircular).frame(width: 42, height: 42).clipShape(Circle())
            LauncherWidgetView(familyOverride: .accessoryCorner).frame(width: 32, height: 32)
          }
        }
        // Every row within the screen's width, so the page never runs off its edges on 40 mm.
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
      }
      .pageTitle("Widget gallery")
      .accessibilityIdentifier("widgetGallery")
    }

    /// Keep the 40 mm Smart Stack slot visible at its actual size, even on a larger watch.
    private func rectangular(_ entry: NowPlayingWidgetEntry) -> some View {
      NowPlayingWidgetView(entry: entry, familyOverride: .accessoryRectangular)
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .frame(maxWidth: 152)
        .frame(height: 69.5)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    /// How Control Center draws the play/pause control (`PlayPauseControl`): its glyph in a circle, lit while on.
    private struct ControlPreview: View {
      let playing: Bool

      var body: some View {
        VStack(spacing: 4) {
          Image(systemName: playing ? "pause.fill" : "play.fill")
            .font(.system(size: 20, weight: .semibold))
            .foregroundStyle(playing ? Theme.onAccent : .white)
            .frame(width: 54, height: 54)
            .background(Circle().fill(playing ? Theme.accent : Color.white.opacity(0.18)))
          Text(playing ? "Playing" : "Paused").font(.caption2).foregroundStyle(Theme.secondary).lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
      }
    }

    private func family<Content: View>(_ name: String, @ViewBuilder content: @escaping (NowPlayingWidgetEntry) -> Content) -> some View {
      VStack(alignment: .leading, spacing: 6) {
        Text(name).font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondary)
        ForEach(cases) { item in
          VStack(alignment: .leading, spacing: 2) {
            Text(item.name).font(.caption2).foregroundStyle(Theme.quiet)
            content(item.entry)
          }
        }
      }
    }
  }
#endif
