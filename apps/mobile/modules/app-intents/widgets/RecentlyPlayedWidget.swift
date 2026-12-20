import SwiftUI
import WidgetKit

struct RecentlyPlayedEntry: TimelineEntry {
  let date: Date
  let signedIn: Bool
  let items: [SurfaceItem]

  static var sample: RecentlyPlayedEntry {
    RecentlyPlayedEntry(date: Date(), signedIn: true, items: [
      SurfaceItem(id: "liked", kind: "liked", title: "Liked Songs", subtitle: "Playlist", artwork: nil, color: nil, link: "playlist/liked"),
      SurfaceItem(id: "album:1", kind: "album", title: "Blue Hour", subtitle: "Mira Vale", artwork: nil, color: "#2D406C", link: "album/sample-1"),
      SurfaceItem(id: "artist:1", kind: "artist", title: "Lumen Drift", subtitle: "Artist", artwork: nil, color: "#4F7A9A", link: "artist/sample-1"),
      SurfaceItem(id: "playlist:1", kind: "playlist", title: "Night Drive", subtitle: "Playlist", artwork: nil, color: "#9A4F6E", link: "playlist/sample-1"),
      SurfaceItem(id: "album:2", kind: "album", title: "Pale Fruit", subtitle: "Glass Orchard", artwork: nil, color: "#397969", link: "album/sample-2"),
      SurfaceItem(id: "mix:1", kind: "mix", title: "Evening Drift", subtitle: "Made for you", artwork: nil, color: "#8B5C2E", link: "songs/mix~sample-1"),
    ])
  }
}

struct RecentlyPlayedProvider: TimelineProvider {
  func placeholder(in context: Context) -> RecentlyPlayedEntry { .sample }

  func getSnapshot(in context: Context, completion: @escaping (RecentlyPlayedEntry) -> Void) {
    let entry = Self.entry(SurfacePaths.read())
    completion(context.isPreview && entry.items.isEmpty ? .sample : entry)
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<RecentlyPlayedEntry>) -> Void) {
    // Written when Home loads in the app, which reloads this widget.
    completion(Timeline(entries: [Self.entry(SurfacePaths.read())], policy: .never))
  }

  static func entry(_ snapshot: SurfaceSnapshot?) -> RecentlyPlayedEntry {
    RecentlyPlayedEntry(date: Date(), signedIn: snapshot?.signedIn ?? false, items: snapshot?.recent ?? [])
  }
}

struct RecentlyPlayedWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "RecentlyPlayed", provider: RecentlyPlayedProvider()) { entry in
      RecentlyPlayedView(entry: entry)
    }
    .configurationDisplayName("Jump Back In")
    .description("What you played lately in Squirmy, a tap away.")
    .supportedFamilies([.systemMedium, .systemLarge])
    .contentMarginsDisabled()
  }
}

struct RecentlyPlayedView: View {
  let entry: RecentlyPlayedEntry
  @Environment(\.widgetFamily) private var family

  /// Medium fits one row of four; Large mirrors Home's 3x2 Jump back in grid so covers fill the card.
  private var columns: Int { family == .systemLarge ? 3 : 4 }
  private var rows: Int { family == .systemLarge ? 2 : 1 }
  private var columnSpacing: CGFloat { family == .systemLarge ? 12 : 10 }
  private var rowSpacing: CGFloat { family == .systemLarge ? 14 : 0 }

  private var visibleItems: [SurfaceItem] {
    Array(entry.items.prefix(columns * rows))
  }

  private var gridColumns: [GridItem] {
    Array(repeating: GridItem(.flexible(), spacing: columnSpacing, alignment: .top), count: columns)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: family == .systemLarge ? 12 : 10) {
      HStack(spacing: 6) {
        Text("Jump back in")
          .font(.subheadline.weight(.bold))
          .foregroundStyle(.primary)
        Spacer(minLength: 4)
        Image(systemName: "waveform")
          .font(.caption.weight(.bold))
          .foregroundStyle(Color.squirmyAccent)
          .widgetAccentable()
          .accessibilityHidden(true)
      }
      if !entry.signedIn {
        message("Open Squirmy to sign in.")
      } else if visibleItems.isEmpty {
        message("Play something in Squirmy and it shows here.")
      } else {
        LazyVGrid(columns: gridColumns, alignment: .leading, spacing: rowSpacing) {
          ForEach(visibleItems) { item in
            tile(item)
          }
        }
        Spacer(minLength: 0)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .padding(14)
    .dynamicTypeSize(...DynamicTypeSize.large)
    .widgetBackground { Color(uiColor: .systemBackground) }
    .widgetURL(WidgetLinks.home)
  }

  private func tile(_ item: SurfaceItem) -> some View {
    let destination = WidgetLinks.url(item.link) ?? WidgetLinks.home
    return VStack(alignment: .leading, spacing: family == .systemLarge ? 5 : 4) {
      CoverView(
        image: WidgetArtwork.image(item.artwork),
        color: item.color,
        symbol: symbol(forKind: item.kind),
        round: item.kind == "artist",
        radius: family == .systemLarge ? 10 : 8,
        symbolSize: family == .systemLarge ? 26 : 20
      )
      Text(item.title)
        .font(family == .systemLarge ? .caption.weight(.semibold) : .caption2.weight(.medium))
        .foregroundStyle(.primary)
        .lineLimit(1)
      if family == .systemLarge, let subtitle = item.subtitle {
        Text(subtitle)
          .font(.caption2)
          .foregroundStyle(.secondary)
          .lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityHidden(true)
    // Overlay the Link over the tile rather than wrapping Image/widgetAccentedRenderingMode
    // directly: WidgetKit drops Link hit-testing over accented UIImage layers.
    .overlay {
      Link(destination: destination) {
        Rectangle()
          .fill(Color.clear)
          .contentShape(Rectangle())
      }
      .accessibilityLabel(item.subtitle.map { "\(item.title), \($0)" } ?? item.title)
    }
  }

  private func message(_ text: String) -> some View {
    Text(text)
      .font(.footnote)
      .foregroundStyle(.secondary)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}
