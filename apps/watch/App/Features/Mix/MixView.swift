import SwiftUI

/// A mix made for the user: its mosaic with Play and the "…", then its songs, as a playlist's page.
struct MixView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @State private var mix = Loader<MixDetail>()

  var body: some View {
    Group {
      if let value = mix.value {
        let summary = value.summary
        let palette = ArtworkPalette.of(summary.artworks.first)
        let context = PlaybackContext.mix(summary)
        DetailPager(palette: palette) {
          HeroPage(
            title: summary.name, subtitle: summary.description.isEmpty ? "Mix" : summary.description, palette: palette,
            canPlay: value.tracks.contains(where: app.canPlay), play: { app.play(value.tracks, context: context) }, menu: .mix(summary)
          ) {
            MosaicCover(artworks: summary.artworks, points: 140, cornerRadius: 0, symbol: "sparkles")
          }
        } content: {
          SongsPage(
            items: value.tracks.enumerated().map { ("\($0.offset)-\($0.element.id)", $0.element) }, context: context,
            download: (.mix, summary.id, summary.name), footer: footer(summary), empty: ("Nothing in this mix yet", "Mixes fill as you listen.")
          )
          .refreshable { await mix.load(app, .mix(id), refresh: true) }
        }
      } else if let error = mix.error {
        ScrollView { EmptyStateView.loadFailed(error) { Task { await mix.load(app, .mix(id), refresh: true) } } }
      } else {
        HeroSkeleton()
      }
    }
    .task { await mix.load(app, .mix(id)) }
  }

  private func footer(_ summary: MixSummary) -> [String] {
    var lines = ["\(plural(summary.trackCount, "song")), \(formatTotalDuration(summary.durationMs))"]
    if let made = summary.generatedAt.flatMap(Self.parse) {
      lines.append("Made \(made.formatted(.relative(presentation: .named)))")
    }
    return lines
  }

  private static func parse(_ text: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
  }
}
