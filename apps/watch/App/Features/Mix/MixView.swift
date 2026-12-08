import SwiftUI

/**
 * A mix made for the user, or the songs like a song, an album or an artist (the server makes those as
 * mixes too, "Similar to …"): its mosaic with Play and the "…", then its songs, as a
 * playlist's page.
 */
struct MixView: View {
  enum Source: Hashable {
    case mix(String)
    case similar(BrowseRoute.SimilarSeed, String)

    var endpoint: Endpoint<MixDetail> {
      switch self {
      case .mix(let id): .mix(id)
      case .similar(.track, let id): .trackMix(id)
      case .similar(.album, let id): .albumMix(id)
      case .similar(.artist, let id): .artistMix(id)
      }
    }
  }

  let source: Source
  @Environment(AppModel.self) private var app
  @State private var mix = Loader<MixDetail>()

  init(id: String) {
    source = .mix(id)
  }

  init(source: Source) {
    self.source = source
  }

  var body: some View {
    Group {
      if let value = mix.value {
        let summary = value.summary
        let palette = ArtworkPalette.of(summary.artworks.first)
        let context = PlaybackContext.mix(summary)
        DetailPager(palette: palette) {
          HeroPage(
            title: summary.name, subtitle: summary.description.isEmpty ? "Mix" : summary.description, palette: palette,
            canPlay: value.tracks.contains(where: app.canPlay), download: (.mix, summary.id),
            play: { app.play(value.tracks, context: context) }, menu: .mix(summary)
          ) {
            MosaicCover(artworks: summary.artworks, points: 140, cornerRadius: 0, symbol: "sparkles")
          }
        } content: {
          SongsPage(
            items: value.tracks.enumerated().map { ("\($0.offset)-\($0.element.id)", $0.element) }, context: context,
            download: (.mix, summary.id, summary.name), footer: footer(summary), empty: ("Nothing in this mix yet", "Mixes fill as you listen.")
          )
          .refreshable { await mix.load(app, source.endpoint, refresh: true) }
        }
      } else if let error = mix.error {
        ScrollView {
          if case .similar = source, error.isRefusal {
            // The server has nothing like it to play (its songs are not analysed yet, or none are playable).
            EmptyStateView(title: "No similar songs yet", message: "Squirmy finds them once it has listened to more of your library.", symbol: "waveform")
          } else {
            EmptyStateView.loadFailed(error) { Task { await mix.load(app, source.endpoint, refresh: true) } }
          }
        }
      } else {
        HeroSkeleton()
      }
    }
    .task { await mix.load(app, source.endpoint) }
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

/**
 * "Similar Songs" under an album's songs: the first three of the server's mix of songs like it,
 * and See All for the rest (`MixView`). It loads when the list reaches it, and is left out
 * when the server has none or they cannot load.
 */
struct SimilarSongsSection: View {
  let seed: BrowseRoute.SimilarSeed
  let id: String
  @Environment(AppModel.self) private var app
  @State private var mix = Loader<MixDetail>()

  private var source: MixView.Source { .similar(seed, id) }

  var body: some View {
    if mix.error == nil && mix.value?.tracks.isEmpty != true {
      Section {
        if let value = mix.value {
          let context = PlaybackContext.mix(value.summary)
          ForEach(Array(value.tracks.prefix(3).enumerated()), id: \.element.id) { index, track in
            Button { app.tapSong(value.tracks, at: index, context: context) } label: { SongRow(track: track) }
              .actionMenu(.track(track, in: value.tracks, at: index, context: context))
              .accessibilityIdentifier("similar-\(index)")
          }
          if value.tracks.count > 3 {
            SeeAllLink(route: .browse(.similarSongs(seed, id)), subject: "Similar songs")
              .accessibilityIdentifier("seeAll-similar")
              .seeAllRow()
          }
        } else {
          SkeletonRows(count: 2)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 2, trailing: 0))
            .task { await mix.load(app, source.endpoint, maxAge: 600) }
        }
      } header: {
        BrowseHeader(title: "Similar songs")
      }
    }
  }
}
